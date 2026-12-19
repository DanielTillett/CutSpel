/*
    Automatic-mode entrypoint injected as the last script of cutspel-auto.
    Never toggles off an already-cut page and respects explicit manual overrides.
*/
(function() {
	if (globalThis.__cutspelV2 && typeof globalThis.__cutspelV2.startAuto === "function") {
		globalThis.__cutspelV2.startAuto();
	}
})();
