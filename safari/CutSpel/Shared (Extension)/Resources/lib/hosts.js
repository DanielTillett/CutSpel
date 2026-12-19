/*
    CutSpel host exclusion matching & Chrome match-pattern validation.
    Shared by background.js, content-script.js, options.js, and Node tests.
*/
(function() {
	if (globalThis.__CUTSPEL_HOSTS) {
		return;
	}

	const DEFAULT_EXCLUDED_HOSTS = Object.freeze(["google.*"]);

	// Concrete Google TLDs registered in Chrome's excludeMatches so Automatic mode
	// skips injection completely on common Google domains, while content-script.js
	// enforces the full google.* TLD regex for every regional domain.
	const GOOGLE_COMMON_TLDS = Object.freeze([
		"google.com",
		"google.com.au",
		"google.co.uk",
		"google.ca",
		"google.co.nz",
		"google.ie",
		"google.de",
		"google.fr",
		"google.co.in",
		"google.co.jp",
		"google.com.br",
		"google.es",
		"google.it",
		"google.nl",
		"google.se",
		"google.ch",
		"google.co.za",
		"google.com.sg",
	]);

	// Matches google.<tld> or <sub.>.google.<tld> with real 2-3 char or ccSLD TLDs only
	// (never matches google.evil.example).
	const GOOGLE_WILDCARD_RE =
		/^(?:[a-z0-9-]+\.)*google\.(?:com|co\.[a-z]{2}|com\.[a-z]{2}|[a-z]{2,3})$/;

	const VALID_HOST_RE =
		/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;

	const VALID_IPV4_RE =
		/^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

	const VALID_WILDCARD_HOST_RE =
		/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.\*$/;

	function normalizeHostPattern(input) {
		if (typeof input !== "string") {
			return null;
		}
		let raw = input.trim().toLowerCase();
		if (!raw) {
			return null;
		}
		// Strip protocol, path, query, fragment, port, and leading "*." if user pasted a URL
		raw = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
		raw = raw.split(/[/?#]/)[0];
		raw = raw.replace(/:\d+$/, "");
		raw = raw.replace(/^\*\./, "");
		raw = raw.replace(/\.$/, "");

		if (raw === "localhost" || VALID_IPV4_RE.test(raw)) {
			return raw;
		}
		if (raw === "google.*" || VALID_WILDCARD_HOST_RE.test(raw)) {
			return raw;
		}
		if (VALID_HOST_RE.test(raw)) {
			return raw;
		}
		return null;
	}

	function normalizeHostList(list) {
		if (!Array.isArray(list)) {
			return Array.from(DEFAULT_EXCLUDED_HOSTS);
		}
		const seen = new Set();
		const out = [];
		for (const item of list) {
			const norm = normalizeHostPattern(item);
			if (norm && !seen.has(norm)) {
				seen.add(norm);
				out.push(norm);
			}
		}
		return out;
	}

	function matchesSinglePattern(hostname, pattern) {
		const host = (hostname || "").toLowerCase().replace(/\.$/, "");
		if (!host || !pattern) {
			return false;
		}
		if (pattern === "google.*") {
			return GOOGLE_WILDCARD_RE.test(host);
		}
		if (pattern.endsWith(".*")) {
			const label = pattern.slice(0, -2);
			const re = new RegExp(
				`^(?:[a-z0-9-]+\\.)*${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.(?:com|co\\.[a-z]{2}|com\\.[a-z]{2}|[a-z]{2,3})$`
			);
			return re.test(host);
		}
		if (pattern === "localhost" || VALID_IPV4_RE.test(pattern)) {
			return host === pattern;
		}
		return host === pattern || host.endsWith("." + pattern);
	}

	function findMatchingPattern(hostname, patterns) {
		if (!hostname || !Array.isArray(patterns)) {
			return null;
		}
		for (const pattern of patterns) {
			if (matchesSinglePattern(hostname, pattern)) {
				return pattern;
			}
		}
		return null;
	}

	function matchesExcludedHost(hostname, patterns) {
		return findMatchingPattern(hostname, patterns) !== null;
	}

	function buildExcludeMatches(patterns) {
		const normalized = normalizeHostList(patterns);
		const matches = new Set();

		for (const pattern of normalized) {
			if (pattern === "google.*") {
				for (const domain of GOOGLE_COMMON_TLDS) {
					matches.add(`*://${domain}/*`);
					matches.add(`*://*.${domain}/*`);
				}
			} else if (pattern === "localhost" || VALID_IPV4_RE.test(pattern)) {
				// Chrome rejects wildcard subdomains on IPs (e.g. *://*.127.0.0.1/*)
				matches.add(`*://${pattern}/*`);
			} else if (VALID_HOST_RE.test(pattern)) {
				matches.add(`*://${pattern}/*`);
				matches.add(`*://*.${pattern}/*`);
			}
		}

		return Array.from(matches);
	}

	function extractHostname(url) {
		if (!url || typeof url !== "string") {
			return null;
		}
		try {
			const parsed = new URL(url);
			if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
				return null;
			}
			return parsed.hostname.toLowerCase();
		} catch {
			return null;
		}
	}

	globalThis.__CUTSPEL_HOSTS = Object.freeze({
		DEFAULT_EXCLUDED_HOSTS,
		GOOGLE_COMMON_TLDS,
		normalizeHostPattern,
		normalizeHostList,
		matchesSinglePattern,
		findMatchingPattern,
		matchesExcludedHost,
		buildExcludeMatches,
		extractHostname,
	});
})();
