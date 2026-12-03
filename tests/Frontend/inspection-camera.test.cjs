const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(
    "resources/views/pages/aftersales/tickets/partials/documents-script.blade.php",
    "utf8",
);
const cameraCode = source.slice(
    source.indexOf("    function prefersCamera()"),
    source.indexOf("    function openQr("),
);

function setup(userAgent = "Android", maxTouchPoints = 1) {
    const inputs = [],
        requests = [],
        modals = [],
        revoked = [];
    let complete;
    const context = {
        navigator: { userAgent, maxTouchPoints },
        document: {
            body: { appendChild() {} },
            createElement() {
                const input = {
                    files: [{ name: "camera.jpg" }],
                    handlers: {},
                    style: {},
                    setAttribute(key, value) {
                        this[key] = value;
                    },
                    addEventListener(event, handler) {
                        this.handlers[event] = handler;
                    },
                    remove() {
                        this.removed = true;
                    },
                    click() {
                        this.clicked = true;
                    },
                };
                inputs.push(input);
                return input;
            },
        },
        URL: {
            createObjectURL: () => "blob:preview",
            revokeObjectURL: (url) => revoked.push(url),
        },
        FormData: class {
            append(key, value) {
                this[key] = value;
            }
        },
        Swal: {
            fire(options) {
                modals.push(options);
                return new Promise((resolve) => {
                    complete = resolve;
                });
            },
            isLoading: () => false,
            showValidationMessage(message) {
                context.validation = message;
            },
        },
        $: {
            ajax: async (options) => {
                requests.push(options);
                if (context.failUpload) throw {};
            },
        },
        API: "/api/aftersales",
        currentId: () => 28,
        esc: (value) => value,
        saveItem: async (item) => requests.push({ save: item }),
        call: async (method, url, body) => {
            requests.push({ method, url, body });
            return { data: { token: "existing-token" } };
        },
        errMsg: (error, fallback) => error.responseJSON?.message || fallback,
        loadForm: () => {
            context.reloaded = true;
        },
        toast: () => {},
    };
    vm.createContext(context);
    vm.runInContext(cameraCode, context);
    context.cameraPhoto = async () => "compressed-photo";
    return {
        context,
        inputs,
        requests,
        modals,
        revoked,
        complete: (result) => complete(result),
    };
}

test("phones and tablets use the camera while desktop and touch laptops keep QR", () => {
    for (const [agent, touches, expected] of [
        ["Android", 5, true],
        ["iPhone", 5, true],
        ["iPad", 5, true],
        ["Macintosh", 5, true],
        ["Macintosh", 0, false],
        ["Windows NT", 10, false],
    ]) {
        assert.equal(setup(agent, touches).context.prefersCamera(), expected);
    }
});

test("camera opens before network requests; confirming saves then uploads to the existing token endpoint", async () => {
    const state = setup();
    state.context.openInspectionPhoto(1, "rs", "camera");
    assert.equal(state.inputs[0].clicked, true);
    assert.equal(state.inputs[0].capture, "environment");
    assert.equal(state.requests.length, 0);
    const change = state.inputs[0].handlers.change();
    await new Promise(setImmediate);
    assert.match(state.modals[0].html, /blob:preview/);
    assert.equal(state.requests.length, 0);
    assert.equal(await state.modals[0].preConfirm(), true);
    assert.equal(state.requests[0].save, 1);
    assert.equal(state.requests[1].body.field_key, "rs");
    assert.equal(state.requests[2].url, "/api/inspection-photo/existing-token");
    assert.equal(state.requests[2].data.photo, "compressed-photo");
    state.complete({ isConfirmed: true });
    await change;
    assert.equal(state.context.reloaded, true);
    assert.deepEqual(state.revoked, ["blob:preview"]);
});

test("cancelling the camera or preview never uploads", async () => {
    const state = setup();
    state.context.openInspectionPhoto(1, "rs", "camera");
    state.inputs[0].handlers.cancel();
    assert.equal(state.inputs[0].removed, true);
    state.context.openInspectionPhoto(1, "rs", "camera");
    const change = state.inputs[1].handlers.change();
    await new Promise(setImmediate);
    state.complete({ isDismissed: true });
    await change;
    assert.equal(state.requests.length, 0);
    assert.deepEqual(state.revoked, ["blob:preview"]);
});

test("failed upload keeps preview available for retry; retake opens the camera again", async () => {
    const state = setup();
    state.context.openInspectionPhoto(1, "rs", "camera");
    const change = state.inputs[0].handlers.change();
    await new Promise(setImmediate);
    state.context.failUpload = true;
    assert.equal(await state.modals[0].preConfirm(), false);
    assert.match(state.context.validation, /try again/);
    assert.equal(state.revoked.length, 0);
    state.context.failUpload = false;
    assert.equal(await state.modals[0].preConfirm(), true);
    state.complete({ isDenied: true });
    await change;
    assert.equal(state.inputs[1].clicked, true);
});

test("TC-12 opens the gallery without capture and sends the original file without a capture timestamp", async () => {
    const state = setup("Windows NT");
    state.context.openInspectionPhoto(1, "rs", "gallery");
    const input = state.inputs[0];
    const file = { name: "gallery.png" };
    input.files = [file];
    assert.equal(input.clicked, true);
    assert.equal(input.capture, undefined);
    assert.equal(state.requests.length, 0);

    const change = input.handlers.change();
    assert.match(state.modals[0].html, /gallery\.png/);
    assert.equal(await state.modals[0].preConfirm(), true);
    assert.equal(state.requests[0].save, 1);
    assert.equal(state.requests[1].url, "/api/aftersales/tickets/28/service-form/inspection/photos");
    assert.equal(state.requests[1].data.item_number, 1);
    assert.equal(state.requests[1].data.field_key, "rs");
    assert.equal(state.requests[1].data.photo, file);
    assert.equal(state.requests[1].data.captured_at, undefined);
    assert.equal(state.requests.length, 2);

    state.complete({ isConfirmed: true });
    await change;
    assert.equal(state.context.reloaded, true);
});

test("TC-12 shows every attached photo and hides the upload actions at the limit", () => {
    const renderCode = source.slice(source.indexOf("    function renderFieldCard("), source.indexOf("    function renderItemRows("));
    const context = vm.createContext({ esc: String });
    vm.runInContext(renderCode, context);
    const photos = Array.from({ length: 5 }, (_, i) => ({ url: `/photo/${i + 1}` }));
    const field = { type: "number", key: "rs", value: "300", photos: photos.slice(0, 4), min_value: null, max_value: null };
    const card = () => context.renderFieldCard({ number: 1 }, field, false);
    assert.match(card(), /data-source="gallery"/);
    assert.match(card(), /data-source="camera"/);
    field.photos = photos;
    assert.equal((card().match(/alt="Proof photo"/g) || []).length, 5);
    assert.match(card(), /data-photo="5"/);
    assert.doesNotMatch(card(), /data-source=/);
});

test("TC-12 QR capture submits a gallery file with the gallery source", async () => {
    const page = fs.readFileSync("resources/views/pages/aftersales/capture.blade.php", "utf8");
    const elements = new Map();
    const requests = [];
    function element(id) {
        if (!elements.has(id)) {
            elements.set(id, {
                dataset: { token: "qr-token" },
                classList: { toggle() {} },
                addEventListener(event, handler) { this[event] = handler; },
                click() { this.opened = true; },
            });
        }
        return elements.get(id);
    }
    vm.runInNewContext(page.split("<script>")[1].split("</script>")[0], {
        document: { getElementById: element },
        URL: { createObjectURL: () => "blob:preview", revokeObjectURL() {} },
        FormData: MapFormData,
        fetch: async (url, options) => {
            requests.push({ url, options });
            return { status: options.method === "POST" ? 201 : 200, json: async () => ({ data: { photo_count: 2 } }) };
        },
    });
    await new Promise(setImmediate);
    assert.equal(element("cPhotoCount").textContent, "2/5 photos attached");
    element("btnGallery").click();
    const picker = element("galleryInput");
    assert.equal(picker.opened, true);
    const file = { name: "gallery.png" };
    picker.files = [file];
    picker.change();
    element("btnSend").click();
    assert.equal(requests[1].url, "/api/inspection-photo/qr-token");
    assert.equal(requests[1].options.body.get("source"), "gallery");
    assert.equal(requests[1].options.body.get("photo"), file);
    assert.equal(requests[1].options.body.has("captured_at"), false);
    await new Promise(setImmediate);
});

class MapFormData extends Map {
    append(key, value) { this.set(key, value); }
}
