# kaminos-test: python
import copy
import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import serve

schema = json.loads(serve.VOLUME_SETTINGS_PRESET_SCHEMA_PATH.read_text())
source = json.loads((serve.ROOT / "artifacts/default-basin/reactant-preview-source.json").read_text())

def stored(layers, **values):
    payload, _ = serve.normalize_volume_settings_preset_payload(source["preset"], schema, tolerate_foreign_controls=True)
    from urllib.parse import urlparse, parse_qsl, urlencode
    route = urlparse(payload["route"])
    params = dict(parse_qsl(route.query, keep_blank_values=True))
    for key, value in values.items():
        entry = payload["domControls"][key]
        entry.pop("rawValue", None)
        entry["value"] = value
        params[entry["param"]] = serve._settings_preset_route_value(value)
    payload["route"] = route._replace(query=urlencode(params)).geturl()
    return serve.write_volume_settings_preset(layers[0][1], "Runtime fixture", payload, {}, schema)["effective"]

with tempfile.TemporaryDirectory() as directory:
    layers = [("local", Path(directory))]
    # Missing historical recipes must not stop a scene's flame from mounting.
    result = serve.read_runtime_volume_settings_preset(layers, "missing-summer-basin", schema)
    assert result["runtimeFallback"]["requestedPresetRef"] == "missing-summer-basin"
    assert result["runtimeFallback"]["warning"]
    controls = result["preset"]["domControls"]
    assert controls["volume-reaction-law"]["value"] == "reactant-v0"
    assert controls["volume-appearance-model"]["value"] == "shred-only"
    assert int(controls["volume-resolution"]["value"]) == 32
    assert int(controls["volume-steps"]["value"]) == 8
    serve.validate_volume_settings_preset_payload(result["preset"], schema)
    # The runtime fallback is ephemeral, never a repair/write of the source library.
    assert list(Path(directory).iterdir()) == []

with tempfile.TemporaryDirectory() as directory:
    layers = [("local", Path(directory))]
    saved = stored(layers)
    result = serve.read_runtime_volume_settings_preset(layers, saved["presetId"], schema)
    assert result["presetId"] == saved["presetId"]
    assert "runtimeFallback" not in result, "current Reactant settings must not be replaced"
    for changes in [{"volume-pressure-solver": "legacy"}, {"volume-pressure-solver": "converged"}, {"volume-projection": 0}, {"volume-projection": 0.001}]:
        unsupported = stored(layers, **changes)
        path = Path(directory) / "presets" / (unsupported["presetId"] + ".json")
        before = path.read_bytes()
        result = serve.read_runtime_volume_settings_preset(layers, unsupported["presetId"], schema)
        assert result.get("runtimeFallback"), f"source pressure prerequisites: {changes}"
        assert path.read_bytes() == before
    unsupported = stored(layers, **{"volume-advection-scheme": "legacy", "volume-common-gas-transport": False})
    result = serve.read_runtime_volume_settings_preset(layers, unsupported["presetId"], schema)
    assert result.get("runtimeFallback"), "separate gas characteristics cannot feed Reactant combustion"
    # A Reactant label alone is insufficient: old source laws cannot feed it.
    invalid = stored(layers, **{"volume-emitter-source-law": "legacy-volume"})
    result = serve.read_runtime_volume_settings_preset(layers, invalid["presetId"], schema)
    assert result.get("runtimeFallback"), "unsupported source must load a preview, not an unlit scene"
    assert result["runtimeFallback"]["historicalLookPreserved"] is False
    # Deliberate corruption remains visible without mutating the archive.
    artifact = Path(directory) / "presets" / (saved["presetId"] + ".json")
    artifact.write_text("{broken")
    original = artifact.read_bytes()
    result = serve.read_runtime_volume_settings_preset(layers, saved["presetId"], schema)
    assert result["runtimeFallback"]["sourceModified"] is False
    assert artifact.read_bytes() == original
    assert ".." not in result["runtimeFallback"]["warning"]

# The picker and inspector must distinguish replacement previews from basins
# that run normally in Workbench but cannot attach to a movable scene source,
# across both current entries and earlierVersions, including rawValue-only
# descriptors and cached summary reads.
with tempfile.TemporaryDirectory() as directory:
    layers = [("local", Path(directory))]
    for changes, mode in [
        ({}, "saved"),
        ({"volume-projection": 0}, "preview"),
        ({"volume-advection-scheme": "maccormack-velocity"}, "unavailable"),
        ({"volume-emitter-source-law": "inflow-boundary"}, "unavailable"),
    ]:
        saved = stored(layers, **changes)
        listing = serve.list_volume_settings_presets_layered(layers, schema)
        entry, = listing["entries"]
        placement = entry.get("sceneFlame")
        assert placement and placement["mode"] == mode, (changes, placement)
        # Mutating the returned dict must not poison the summary cache.
        placement["mode"] = "mutated"
        reread, = serve.list_volume_settings_presets_layered(layers, schema)["entries"]
        assert reread["sceneFlame"]["mode"] == mode
        result = serve.read_runtime_volume_settings_preset(layers, entry["presetId"], schema)
        assert ("runtimeFallback" in result) == (mode == "preview")
        if mode == "preview":
            assert placement["reason"] == result["runtimeFallback"]["reason"]
            assert ".." not in result["runtimeFallback"]["warning"]
        if mode == "unavailable":
            assert reread["sceneFlame"]["reason"]
    earlier = listing.get("earlierVersions") or []
    assert earlier and all("sceneFlame" in row for row in earlier), earlier

# rawValue-only select descriptors must classify identically to value descriptors (P3-1).
raw_only_doc = copy.deepcopy(source)
raw_only_doc["preset"], raw_only_doc["schemaProjection"] = serve.normalize_volume_settings_preset_payload(
    source["preset"], schema, tolerate_foreign_controls=True
)
for key in ("volume-emitter-source-law", "volume-advection-scheme", "volume-time-step"):
    descriptor = raw_only_doc["preset"]["domControls"][key]
    raw_val = str(descriptor.pop("value"))
    descriptor["rawValue"] = raw_val
assert serve._scene_flame_choice(raw_only_doc) == {"mode": "saved"}

# Reopening a scene authored with @reactant-preview looks up the preview's
# immutable content hash (vsp-...). When that hash is not saved as a user file,
# runtime read must return the matching built-in preview cleanly without a
# false "BASIN REPLACED ... not found in any basin store" fallback alarm,
# while deliberate corruption of a stored copy still surfaces runtimeFallback.
with tempfile.TemporaryDirectory() as directory:
    layers = [("local", Path(directory))]
    explicit = serve.read_runtime_volume_settings_preset(layers, "@reactant-preview", schema)
    preview_id = explicit["presetId"]
    assert explicit["runtimeFallback"]["requestedPresetRef"] == "@reactant-preview"
    assert explicit["runtimeFallback"]["effectivePresetId"] == preview_id
    reopened = serve.read_runtime_volume_settings_preset(layers, preview_id, schema)
    assert reopened["presetId"] == preview_id
    assert reopened["label"] == "Reactant preview"
    assert "runtimeFallback" not in reopened, "reopening a scene pinned to the built-in preview hash must not raise a false BASIN REPLACED warning"
    assert list(Path(directory).iterdir()) == []
    # If a file at preview_id DOES exist on disk and is corrupt, corruption still triggers fallback.
    presets_dir = Path(directory) / "presets"
    presets_dir.mkdir(parents=True, exist_ok=True)
    corrupt_path = presets_dir / f"{preview_id}.json"
    corrupt_path.write_text("{corrupt")
    corrupt_read = serve.read_runtime_volume_settings_preset(layers, preview_id, schema)
    assert "runtimeFallback" in corrupt_read
    assert "BASIN REPLACED" in corrupt_read["runtimeFallback"]["warning"]

