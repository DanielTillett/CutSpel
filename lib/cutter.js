/*
    CutSpel pure text conversion engine.
    Shared by content scripts, the Options live playground, and Node tests.
*/
(function() {
	if (globalThis.__CUTSPEL_CUTTER) {
		return;
	}

	const HAS_ASCII_LETTER_RE = /[A-Za-z]/;
	const HAS_LOWER_ASCII_RE = /[a-z]/;
	const ASCII_WORDS_RE = /[A-Za-z]+/g;
	const PURE_ASCII_TOKEN_RE = /^[A-Za-z]+(?:'[A-Za-z]+)?$/;
	const LOWER_RE = /^[a-z]+(?:'[a-z]+)?$/;
	const TITLE_RE = /^[A-Z][a-z]*(?:'[a-z]+)?$/;
	const UPPER_RE = /^[A-Z]+(?:'[A-Z]+)?$/;
	const UPPER_POSSESSIVE_RE = /^([A-Z]+)'s$/;

	// Common TLDs and technical file extensions protected when directly attached via dot.
	const EXT_OR_TLD =
		"(?:com|org|net|edu|gov|mil|int|io|co|uk|au|nz|ca|ie|de|fr|jp|in|cn|br|eu|us|dev|app|ai|me|tv|info|biz|xyz|gg|page|site|cloud|tech|news|company|agency|digital|world|today|store|shop|blog|wiki|live|online|media|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|html|htm|css|scss|less|json|jsonl|csv|tsv|md|txt|xml|yml|yaml|toml|ini|env|sql|sh|bash|zsh|bat|ps1|png|jpg|jpeg|gif|svg|webp|ico|avif|pdf|zip|gz|tar|tgz|dmg|exe|dll|so|wasm|woff|woff2|ttf|otf|mp3|mp4|wav|webm|mov)";

	const WORD_CLASS = "[\\p{L}\\p{M}\\p{N}_\\u00AD\\u200B-\\u200D\\uFEFF]";
	const WORD_BRANCH = `(${WORD_CLASS}+(?:['’]${WORD_CLASS}+)*)`;
	const URL_BRANCH = "https?:\\/\\/[^\\s<>\"`]+|\\bwww\\.[^\\s<>\"`]+";
	const DOMAIN_OR_FILE_BRANCH =
		`(?<![\\p{L}\\p{N}_.-])(?:[A-Za-z0-9-]{1,63}\\.){1,6}(?:${EXT_OR_TLD})(?:\\/[^\\s<>\"\`]*)?(?![\\p{L}\\p{N}_-])`;
	// Bounded local-part (<=64 chars) anchored to prevent quadratic backtracking on long punctuation runs.
	const EMAIL_BRANCH =
		"(?<![\\p{L}\\p{N}._+'-])[\\p{L}\\p{N}._+'-]{1,64}@[\\p{L}\\p{N}-]+(?:\\.[\\p{L}\\p{N}-]+)+";

	// Two compiled regexes: skip email scanning completely on the ~99.9% of text nodes without '@'.
	const TOKEN_RE_NO_EMAIL = new RegExp(
		`(?:${URL_BRANCH}|${DOMAIN_OR_FILE_BRANCH})|${WORD_BRANCH}`,
		"giu"
	);
	const TOKEN_RE_WITH_EMAIL = new RegExp(
		`(?:${URL_BRANCH}|${EMAIL_BRANCH}|${DOMAIN_OR_FILE_BRANCH})|${WORD_BRANCH}`,
		"giu"
	);

	function decodeTier(encoded, targetMap) {
		if (!encoded) {
			return targetMap;
		}
		let prevKey = "";
		let i = 0;
		const len = encoded.length;
		while (i < len) {
			let nl = encoded.indexOf("\n", i);
			if (nl === -1) nl = len;
			const comma = encoded.indexOf(",", i);
			const keyPrefix = parseInt(encoded[i], 36);
			const k = prevKey.slice(0, keyPrefix) + encoded.slice(i + 1, comma);
			const valPrefix = parseInt(encoded[comma + 1], 36);
			if (encoded.charCodeAt(nl - 1) === 43) {
				const v = k.slice(0, valPrefix) + encoded.slice(comma + 2, nl - 1);
				targetMap.set(k, v);
				targetMap.set(k + "s", v + "s");
			} else {
				targetMap.set(k, k.slice(0, valPrefix) + encoded.slice(comma + 2, nl));
			}
			prevKey = k;
			i = nl + 1;
		}
		return targetMap;
	}

	function checkAllCapsRun(text) {
		// Allow lowercase "'s" inside an otherwise ALL-CAPS headline (e.g. "THE PEOPLE's CHOICE"),
		// while ensuring standalone "WHO's" counts as only 1 word (not a 2-word headline).
		const stripped = text.replace(/['’]s\b/g, "");
		if (HAS_LOWER_ASCII_RE.test(stripped)) {
			return false;
		}
		ASCII_WORDS_RE.lastIndex = 0;
		let words = 0;
		while (ASCII_WORDS_RE.exec(stripped) !== null) {
			words++;
			if (words >= 2) {
				return true;
			}
		}
		return false;
	}

	function applyTypography(cut, hasCurly) {
		return hasCurly && cut.includes("'") ? cut.replace(/'/g, "’") : cut;
	}

	function normalizeMode(mode) {
		if (mode === "advanced" || mode === "intermediate" || mode === "basic") {
			return mode;
		}
		return "basic";
	}

	function normalizeIgnoredWord(input) {
		if (typeof input !== "string") return null;
		const norm = input.trim().toLowerCase().replace(/’/g, "'");
		if (!norm || !PURE_ASCII_TOKEN_RE.test(norm) || norm.length < 2 || norm.length > 40) {
			return null;
		}
		return norm;
	}

	function normalizeIgnoredWords(list) {
		if (!Array.isArray(list)) return [];
		const seen = new Set();
		const out = [];
		for (const item of list) {
			const norm = normalizeIgnoredWord(item);
			if (norm && !seen.has(norm)) {
				seen.add(norm);
				out.push(norm);
			}
		}
		return out;
	}

	function createCutter(wordsBundle, mode, ignoredWords) {
		const normalizedMode = normalizeMode(mode);
		const meta = wordsBundle.meta || { minLen: 2, maxLen: 20 };
		const minLen = meta.minLen || 2;
		const maxLen = (meta.maxLen || 20) + 2; // allow stem + "'s"
		const ignoredSet = new Set(normalizeIgnoredWords(ignoredWords));

		let dict = null;
		let contractionsSet = null;

		function ensureLoaded() {
			if (dict !== null) {
				return;
			}
			dict = new Map();
			decodeTier(wordsBundle.basicRaw, dict);
			if (normalizedMode === "intermediate" || normalizedMode === "advanced") {
				decodeTier(wordsBundle.interRaw, dict);
			}
			if (normalizedMode === "advanced") {
				decodeTier(wordsBundle.advRaw, dict);
			}
			contractionsSet = new Set(wordsBundle.contractions || []);
		}

		function lookupToken(raw, getIsAllCapsRun) {
			if (raw.length < minLen || raw.length > maxLen) {
				return null;
			}
			const hasCurly = raw.includes("’");
			const norm = hasCurly ? raw.replace(/’/g, "'") : raw;
			if (!PURE_ASCII_TOKEN_RE.test(norm)) {
				return null;
			}

			let caseKind = null;
			if (LOWER_RE.test(norm)) {
				caseKind = "lower";
			} else if (TITLE_RE.test(norm)) {
				caseKind = "title";
			} else if (UPPER_RE.test(norm)) {
				caseKind = "upper";
			} else if (UPPER_POSSESSIVE_RE.test(norm)) {
				caseKind = "upperPossessive";
			} else {
				// Mixed-case identifier (e.g. iPhone, JavaScript, WiLL, McDonald)
				return null;
			}

			if (caseKind === "upper" || caseKind === "upperPossessive") {
				const stemLetters =
					caseKind === "upperPossessive"
						? norm.length - 2
						: norm.includes("'")
							? norm.length - 1
							: norm.length;
				if (stemLetters <= 4 && !getIsAllCapsRun()) {
					// Protect isolated short ALL-CAPS acronyms (e.g. WHO, WHO's)
					return null;
				}
			}

			ensureLoaded();
			const lowerKey = caseKind === "lower" ? norm : norm.toLowerCase();
			// Check exact ignored word AND ignored stem before direct lookup so explicit
			// dictionary "'s" entries (e.g. three's, what's, who's) also honor ignoring the stem.
			if (
				ignoredSet.has(lowerKey) ||
				(lowerKey.endsWith("'s") && ignoredSet.has(lowerKey.slice(0, -2)))
			) {
				return null;
			}
			let cut = dict.get(lowerKey);
			let possessiveFallback = false;

			if (
				cut === undefined &&
				lowerKey.endsWith("'s") &&
				!contractionsSet.has(lowerKey)
			) {
				const stemCut = dict.get(lowerKey.slice(0, -2));
				if (stemCut !== undefined) {
					cut = stemCut + "'s";
					possessiveFallback = true;
				}
			}

			if (cut === undefined) {
				return null;
			}

			let formatted;
			if (caseKind === "lower") {
				formatted = cut;
			} else if (caseKind === "title") {
				formatted = cut.charAt(0).toUpperCase() + cut.slice(1);
			} else if (caseKind === "upperPossessive") {
				// Preserve lowercase 's (e.g. PEOPLE's -> PEPLE's, WHAT's -> WAT's)
				formatted = cut.endsWith("'s")
					? cut.slice(0, -2).toUpperCase() + "'s"
					: cut.toUpperCase();
			} else {
				formatted = cut.toUpperCase();
			}

			formatted = applyTypography(formatted, hasCurly);
			return formatted === raw ? null : formatted;
		}

		function cutText(text) {
			if (!text || text.length < minLen || !HAS_ASCII_LETTER_RE.test(text)) {
				return { text, count: 0 };
			}

			let cachedAllCaps = null;
			const getIsAllCapsRun = () => {
				if (cachedAllCaps === null) {
					cachedAllCaps = checkAllCapsRun(text);
				}
				return cachedAllCaps;
			};

			const re = text.includes("@") ? TOKEN_RE_WITH_EMAIL : TOKEN_RE_NO_EMAIL;
			re.lastIndex = 0;

			let count = 0;
			const out = text.replace(re, (match, word) => {
				if (!word) {
					return match;
				}
				const replacement = lookupToken(word, getIsAllCapsRun);
				if (replacement === null) {
					return match;
				}
				count++;
				return replacement;
			});

			return { text: out, count };
		}

		function cutWithSpans(text) {
			if (!text || text.length < minLen || !HAS_ASCII_LETTER_RE.test(text)) {
				return {
					spans: text ? [{ text }] : [],
					count: 0,
					charsSaved: 0,
				};
			}

			let cachedAllCaps = null;
			const getIsAllCapsRun = () => {
				if (cachedAllCaps === null) {
					cachedAllCaps = checkAllCapsRun(text);
				}
				return cachedAllCaps;
			};

			const re = text.includes("@") ? TOKEN_RE_WITH_EMAIL : TOKEN_RE_NO_EMAIL;
			re.lastIndex = 0;

			const spans = [];
			let lastIndex = 0;
			let count = 0;
			let charsSaved = 0;
			let match;

			while ((match = re.exec(text)) !== null) {
				const word = match[1];
				if (!word) {
					continue;
				}
				const replacement = lookupToken(word, getIsAllCapsRun);
				if (replacement === null) {
					continue;
				}
				if (match.index > lastIndex) {
					spans.push({ text: text.slice(lastIndex, match.index) });
				}
				spans.push({ text: replacement, orig: word });
				count++;
				charsSaved += word.length - replacement.length;
				lastIndex = match.index + match[0].length;
			}

			if (lastIndex < text.length) {
				spans.push({ text: text.slice(lastIndex) });
			}

			return { spans, count, charsSaved };
		}

		return {
			mode: normalizedMode,
			cutText,
			cutWithSpans,
			isLoaded: () => dict !== null,
		};
	}

	globalThis.__CUTSPEL_CUTTER = Object.freeze({
		decodeTier,
		createCutter,
		normalizeMode,
		normalizeIgnoredWord,
		normalizeIgnoredWords,
	});
})();
