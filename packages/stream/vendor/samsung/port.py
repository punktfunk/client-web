"""Ports Samsung's EMSS glue from Emscripten 1.39 to the Emscripten this package links with.

The input is `emscripten/src` of Samsung's Emscripten SDK 1.39.4.7. Syntax only, no behaviour.
Regenerate: python3 port.py <samsung emscripten/src> <this directory>
"""
import re
import sys

src, out = sys.argv[1:]


def sub(pattern, replacement, text):
    text, n = re.subn(pattern, replacement, text)
    assert n, pattern
    return text


HELPERS = "'$UTF8ToString', '$lengthBytesUTF8', '$stringToUTF8', '$setValue', '$getValue', 'malloc', 'free'"
LISTENERS = (
    ("mediaElement", "WasmHTMLMediaElement", "mediaElementHandlers"),
    ("EMSS", "WasmElementaryMediaStreamSource", "EMSSHandlers"),
    ("elementaryMediaTrack", "WasmElementaryMediaTrack", "elementaryMediaTrackHandlers"),
)

for name in ("library_tizen_emss.js", "library_tizen_tv_wasm.js"):
    text = open(f"{src}/{name}").read()
    text = text.replace("TIZEN_EMSS_DEBUG", "ASSERTIONS").replace("TIZEN_TV_WASM_DEBUG", "ASSERTIONS")

    # `makeDynCall` takes the function pointer now: makeDynCall('vi') }}} (f, …) -> makeDynCall('vi', 'f') }}} (…)
    if "makeDynCall(" in text:
        text = sub(r"makeDynCall\('(\w+)'\) \}\}\} \(\s*(\w+),", r"makeDynCall('\1', '\2') }}} (", text)

    # A library may no longer emit its own source, so the generated listener setters are spelled out.
    block = re.search(r"\n  \{\{\{\n    const makeEventHandlerFor.*?\n  \}\}\}\n", text, re.S)
    if block:
        rows = []
        for prefix, impl, handlers in LISTENERS:
            events = re.search(rf"const {handlers} = \[(.*?)\]", block[0], re.S)[1]
            for event in re.findall(r"'(On\w+)'", events):
                rows.append(
                    f"  {prefix}Set{event}__deps: ['${impl}'],\n"
                    f"  {prefix}Set{event}: function(handle, eventHandler, userData) {{\n"
                    f"    return {impl}._setListener(handle, '{event.lower()[2:]}',\n"
                    f"      () => {{{{{{ makeDynCall('vi', 'eventHandler') }}}}}}(userData));\n"
                    f"  }},\n"
                )
        text = text[: block.start()] + "\n" + "".join(rows) + text[block.end() :]

    # Helpers that used to be global are dependencies now. The module is an ES module, so strict
    # mode: an assignment to an undeclared name throws while the page loads.
    if "$EmssCommon__deps" in text:
        text = sub(r"\$EmssCommon__deps: \[", f"$EmssCommon__deps: [{HELPERS}, ", text)
        text = sub(r"\n( +)(GENERIC_MEDIA_PIPELINE_ERROR_DESCRIPTIONS = )", r"\n\1const \2", text)
        text = sub(r"\n( +)(config = EmssMediaKey\._makeDRM)", r"\n\1const \2", text)
    else:
        text = text.replace("  $TIZENTVWASM: {", f"  $TIZENTVWASM__deps: [{HELPERS}],\n  $TIZENTVWASM: {{", 1)

    open(f"{out}/{name}", "w").write(text)
