globalThis.show = function show(platform, enabled, useSettingsInsteadOfPreferences) {
    document.body.classList.add(`platform-${platform}`);

    if (useSettingsInsteadOfPreferences) {
        const onEl = document.querySelector(".platform-mac.state-on");
        const offEl = document.querySelector(".platform-mac.state-off");
        const unkEl = document.querySelector(".platform-mac.state-unknown");
        const prefBtn = document.querySelector("button.open-preferences");
        if (onEl) onEl.innerText = "CutSpel’s extension is currently on. You can turn it off in the Extensions section of Safari Settings.";
        if (offEl) offEl.innerText = "CutSpel’s extension is currently off. You can turn it on in the Extensions section of Safari Settings.";
        if (unkEl) unkEl.innerText = "You can turn on CutSpel’s extension in the Extensions section of Safari Settings.";
        if (prefBtn) prefBtn.innerText = "Quit and Open Safari Settings…";
    }

    if (typeof enabled === "boolean") {
        document.body.classList.toggle("state-on", enabled);
        document.body.classList.toggle("state-off", !enabled);
    } else {
        document.body.classList.remove("state-on");
        document.body.classList.remove("state-off");
    }
}

function openPreferences() {
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.controller) {
        window.webkit.messageHandlers.controller.postMessage("open-preferences");
    }
}

const prefButton = document.querySelector("button.open-preferences");
if (prefButton) {
    prefButton.addEventListener("click", openPreferences);
}

(function initAppPlayground() {
    const wordsBundle = globalThis.__CUTSPEL_WORDS;
    const cutterLib = globalThis.__CUTSPEL_CUTTER;
    const inputEl = document.getElementById("pg-input");
    const outputEl = document.getElementById("pg-output");
    const statsEl = document.getElementById("pg-stats");
    const resetBtn = document.getElementById("pg-reset");
    const tierBtns = Array.from(document.querySelectorAll(".tier-btn[data-mode]"));

    if (!wordsBundle || !cutterLib || typeof cutterLib.createCutter !== "function" || !inputEl || !outputEl || !statsEl) {
        return;
    }

    const SAMPLE_TEXT =
        "People often wonder whether English spelling could become simpler without losing its history. " +
        "CutSpel converts common words locally in your browser while leaving code like JavaScript, URLs such as https://www.cutspel.com, and acronyms like WHO untouched.";

    const cutters = { basic: null, intermediate: null, advanced: null };
    let currentMode = "basic";

    function getCutter(mode) {
        const key = mode === "advanced" || mode === "intermediate" ? mode : "basic";
        if (!cutters[key]) {
            cutters[key] = cutterLib.createCutter(wordsBundle, key);
        }
        return cutters[key];
    }

    const meta = wordsBundle.meta;
    if (meta) {
        const counts = {
            basic: meta.basicCount,
            intermediate: meta.intermediateCount,
            advanced: meta.totalCount,
        };
        for (const btn of tierBtns) {
            const c = btn.querySelector("[data-count]");
            const n = counts[btn.dataset.mode];
            if (c && typeof n === "number") {
                c.textContent = n.toLocaleString("en-US");
            }
        }
    }

    function render() {
        const cutter = getCutter(currentMode);
        const res = cutter.cutWithSpans(inputEl.value);
        outputEl.textContent = "";
        const frag = document.createDocumentFragment();
        for (const span of res.spans) {
            if (span.orig) {
                const mark = document.createElement("mark");
                mark.textContent = span.text;
                mark.title = `Original: ${span.orig}`;
                frag.appendChild(mark);
            } else {
                frag.appendChild(document.createTextNode(span.text));
            }
        }
        outputEl.appendChild(frag);
        const wUnit = res.count === 1 ? "word" : "words";
        const cUnit = res.charsSaved === 1 ? "letter" : "letters";
        statsEl.textContent = `${res.count} ${wUnit} cut · ${res.charsSaved} ${cUnit} saved`;
    }

    function setMode(nextMode) {
        currentMode = nextMode;
        for (const btn of tierBtns) {
            const active = btn.dataset.mode === nextMode;
            btn.setAttribute("aria-checked", String(active));
            btn.setAttribute("tabindex", active ? "0" : "-1");
        }
        render();
    }

    for (let i = 0; i < tierBtns.length; i++) {
        const btn = tierBtns[i];
        btn.addEventListener("click", () => setMode(btn.dataset.mode));
        btn.addEventListener("keydown", (e) => {
            let nextIdx = -1;
            if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                nextIdx = (i + 1) % tierBtns.length;
            } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                nextIdx = (i - 1 + tierBtns.length) % tierBtns.length;
            } else if (e.key === "Home") {
                nextIdx = 0;
            } else if (e.key === "End") {
                nextIdx = tierBtns.length - 1;
            }
            if (nextIdx !== -1) {
                e.preventDefault();
                if (typeof tierBtns[nextIdx].focus === "function") {
                    tierBtns[nextIdx].focus();
                }
                setMode(tierBtns[nextIdx].dataset.mode);
            }
        });
    }

    inputEl.value = SAMPLE_TEXT;
    inputEl.addEventListener("input", render);
    if (resetBtn) {
        resetBtn.addEventListener("click", () => {
            inputEl.value = SAMPLE_TEXT;
            render();
        });
    }

    render();
})();
