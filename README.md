# The Problem with English Spelling

> "Lost causes are the only ones worth fighting for."
> — Clarence Darrow

English spelling is notoriously inconsistent and archaic. It causes endless confusion for people learning to read and write English and it takes far longer to master than it should. While everyone agrees that English spelling is a mess, major reform has not occurred despite more than [70 serious proposals over the centuries](https://www.spellingsociety.org/uploaded_books/cschap1.pdf). The [reasons spelling reform has failed](https://en.wikipedia.org/wiki/English_language_spelling_reform) are numerous.

- There is no central authority that can impose any reform — "No English Academy".
- There is strong resistance to change from people who have already mastered traditional spelling — "Spelling is easy so why should we change".
- Reform would change the spelling of most words and significantly alter the appearance of written English — "This writing looks funny and is hard to read".
- At the start of any reform there are no readers familiar with the new spelling. This discourages writers using the new spelling which prevents readers learning the new spelling — "[Chicken-and-egg problem](https://en.wikipedia.org/wiki/Chicken_or_the_egg)".
- There is an enormous body of existing texts that use traditional spelling — "If we fixed spelling we would have to reprint all the books".

## Can English be Reformed?

These seemingly intractable problems have made English spelling reform the classic "lost cause" favoured only by cranks and eccentrics. While history predicts that any "big bang" reform (i.e. updating all spelling at once to a new system) is doomed to failure, [Noah Webster's](https://en.wikipedia.org/wiki/Noah_Webster) limited success in improving English spelling showed that it is possible. Webster succeeded where he removed redundant letters from words (e.g. colour » color, traveller » traveler) and failed where he tried to make large changes to the appearance of common words (e.g. tongue » tung).

Webster's reforms demonstrated that more efficient spellings can displace archaic forms via familiarity alone. A recent example of this effect is the change in Australian usage from the archaic English *gaol* to the newer American *jail*. No one in Australia imposed this change — it occurred spontaneously as Australians became more familiar with the *jail* variant and chose to use it over the less clear *gaol*.

## Cut Spelling

Many of the English words which cause the most spelling and pronunciation difficulties are those that contain redundant letters. Simply eliminating the redundant letters in words would solve many problems without significantly changing the appearance and use of written English.

This simple idea was developed by Christopher Upward and colleagues into [*Cut Spelling*](https://www.spellingsociety.org/uploaded_leaflets/1998cutspel-leaflet.pdf). Their approach removes the redundant letters, along with a small number of letter substitutions, to reduce the complexity of English spelling and improve writing speed. *Cut Spelling* does not try to solve all the problems caused by the existing English spelling system (this would require changing to a totally phonetic system), but it does remove the worst difficulties. The advantage of *Cut Spelling* over other proposals is that people accustomed to traditional spelling can quickly adapt to using it with little or no effort.

*Cut Spelling* uses a [limited number of cutting and substitution rules](https://en.wikipedia.org/wiki/Cut_Spelling) to transform traditional spellings.

### Cutting Rules

1. **Cut letters irrelevant to pronunciation.** This rule removes most silent letters, except when these letters (such as the "magic e") help with pronunciation (e.g. *people* » *peple*, *knife* » *nife*, *low* » *lo*).
2. **Cut unstressed vowels before l,m,n,r** (e.g. *symbol* » *symbl*, *lemon* » *lemn*, *permanent* » *permnnt*, *churches* » *churchs*, *edible* » *edbl*).
3. **Cut doubled consonants except when both consonants are sounded** (e.g. *innate* » *inate*, *spell* » *spel*, but the *"ll"* in *holly* is kept).

### Substitution Rules

1. **"*gh*" and "*ph*" become "*f*" when pronounced as the "*f*" in *father*** (e.g. *draught* » *draft*, *sulphur* » *sulfr*, *photograph* » *fotograf*).
2. **"*g*" is changed to "*j*" when pronounced as the "*j*" in *jump*** (e.g. *judge* » *juj*, *rouge* » *ruje*).
3. **"*ig*" and "*igh*" are changed to "y" when pronounced as the "*y*" in *fly*** (e.g. *flight* » *flyt*, *sign* » *syn*).

*Cut Spelling* has a number of optional rules such as replacing "*ch*" with "*k*" when it is pronounced as the "*k*" in *keep* and replacing "*–tion*", "*–cian*", "*–sion*" and "*–ssion*" with "*–shn*".

One of the most attractive features of *Cut Spelling* is that if a writer has doubts whether a letter should be cut or substituted in any word then the convention is to make no changes. This "no-change" rule enables *Cut Spelling* to be mixed with traditional spelling without causing comprehension issues.

## CutSpel

Despite the great potential of *Cut Spelling*, it has failed to attract mainstream interest. It faces the classic [chicken-and-egg problem](https://en.wikipedia.org/wiki/Chicken_or_the_egg) in that until people are reading texts written using *Cut Spelling*, writers will not use it. Readers cannot become familiar with *Cut Spelling* unless they read texts written using it. To break *Cut Spelling* out of this [vicious circle](https://en.wikipedia.org/wiki/Vicious_circle) I have written a free **Google Chrome Extension (CutSpel)** which automatically converts the text of webpages from traditional to *Cut Spelling*.

**CutSpel** enables readers to become comfortable with *Cut Spelling* while allowing writers to use traditional spelling until they feel their audience is willing to read text written using *Cut Spelling*. As more readers become familiar with *Cut Spelling* (via **CutSpel**) more writers will use it, creating a [virtuous circle](https://en.wikipedia.org/wiki/Vicious_circle) where spelling reform can occur organically without the need for it to be imposed from above by some non-existent language authority.

## Installing CutSpel

[**CutSpel** can be found on the Chrome Web Store](https://chromewebstore.google.com/detail/cutspel/hejdneglgebohchokjedbfkmaajplkkk). Version 1.2 works in Google Chrome 119+ (and Microsoft Edge) and requires no special permissions to install.

To run it from this repository instead, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the `CutSpel` folder. No build step is required to load the unpacked extension.

To build clean Chrome, Firefox (Gecko 140+ / Android 142+), and Safari (macOS + iOS) distribution packages, run `node scripts/build-dist.mjs` (outputs `dist/chrome/`, `dist/firefox/`, `dist/safari/`, the store upload packages `dist/cutspel-<version>-chrome.zip`, `dist/cutspel-<version>-firefox.zip` and `dist/cutspel-<version>-source.zip` (AMO source upload), plus `dist/build-info.json` recording the commit and SHA-256 of each zip, and syncs the Safari Xcode project in `safari/CutSpel/`). The zips are deterministic, so the same commit always produces byte-identical packages; the script warns if tracked files have uncommitted changes.

For **Safari (macOS 13.3+ / Safari 16.4+ & iOS/iPadOS 17+)**, open `safari/CutSpel/CutSpel.xcodeproj` in Xcode, choose your Apple Development Team under Signing & Capabilities, and run the **CutSpel (macOS)** or **CutSpel (iOS)** scheme (or archive for App Store Connect). The companion app includes a built-in **Try CutSpel Live** playground and Apple's `PrivacyInfo.xcprivacy` manifest. On macOS Safari, click the toolbar button (or press `⌥⇧C`) for instant cut/restore and right-click any page → **CutSpel** for mode switching, site exclusions, and Options & Playground. On iOS/iPadOS Safari, `CutSpel Extension (iOS)` declares a static touch-friendly popup with Cut/Restore, Basic/Intermediate/Advanced tiers, site exclusion, and Options & Playground.

## Using CutSpel

Click the **CutSpel Icon** in the **Chrome Toolbar** (or press **`Alt+Shift+C`**, customizable in `chrome://extensions/shortcuts`) to convert the page you are reading to *Cut Spelling*. Click or press it again to restore the traditional spelling.

- **Icon & stats badge:** The icon turns green on a cut page with an optional compact badge showing the cut word count (toggleable in Options), and the hover tooltip shows the count and next action. Right-click the toolbar icon to switch modes or exclude the current site.
- **Dynamic pages, Shadow DOM & iframes:** Text added or updated in place after loading (such as comments, streaming text, open Shadow DOM components, and accessible iframes) is converted automatically and restored when you toggle off.
- **Safe reading-aid protection:** Code blocks (`<pre>`, `<code>`, `<kbd>`, `<samp>`, `<var>`, `<math>`), URLs, email addresses, mixed-case identifiers (such as `JavaScript` or `iPhone`), isolated short all-caps acronyms (such as `WHO`), `[translate="no"]` / `.notranslate` regions, non-English `lang` spans, and editable text fields are skipped. If a cut region becomes editable or focused for editing, CutSpel restores its traditional spelling to help avoid submitting cut spelling back to websites.

**CutSpel** has three progressive dictionary tiers — **Basic**, **Intermediate**, and **Advanced** — plus a personal **Never Cut These Words** list, **Automatic Mode**, **Excluded Sites**, and a **Live CutSpel Playground**, all configurable on the extension options page.

### Basic Mode

Modifies 859 of the most common English words (with aligned word families and both US and UK/Australian variants) while avoiding disruptive *Cut Spelling* changes such as *eye* » *y*. Easy to read right away. Switching modes updates already-cut tabs immediately.

### Intermediate Mode

Modifies 2,949 words by adding gentle single-letter redundant deletions (such as *browser* » *browsr*, *server* » *servr*, *comment* » *coment*) without introducing letter substitutions. Ideal for easing into full Cut Spelling.

### Advanced Mode

Modifies 4,290 common English words using the full curated *Cut Spelling* dictionary (including substitutions, contractions, and US and UK/Australian variants). Note that because conversion is dictionary-based rather than a proper-noun parser, names or brands that coincide with common English dictionary words (such as *Will* or *Apple*) are converted unless added to your **Never Cut These Words** list or skipped by mixed-case/acronym rules. Most readers adjust and read at their normal pace after a few hours.

### Automatic Mode & Excluded Sites

Tick **Cut every page automatically** on the options page to convert eligible English pages as they load without clicking. Chrome will ask for permission to read and change websites; unticking the box restores automatically cut tabs (while leaving manually clicked tabs intact) and requests removal of that permission.

You can exclude specific domains (e.g. `google.*`, `docs.example.com`) from Automatic Mode on the options page or by right-clicking the **CutSpel** toolbar icon and toggling **Never cut this site**.

### Privacy

**CutSpel** changes spelling locally inside your browser only. It does not collect, store, or transmit any of the pages you read; it stores your extension preferences locally (mirrored via Chrome Sync / Firefox Sync `storage.sync` where supported, while Safari stores preferences locally per device and Automatic Mode always stays per-device) and temporary per-tab active/count state in `storage.session` while the browser is running.

## Development, Testing & Distribution

The human-edited dictionary source lives in `cutspel.csv` (`traditional,cut,mode` where `mode` is `basic`, `intermediate`, or `advanced`). Whenever you edit `cutspel.csv`, regenerate the committed compact runtime bundle `words.js` and run the zero-dependency test & build scripts:

```bash
node scripts/build-words.mjs                                      # regenerate words.js from cutspel.csv
node scripts/build-words.mjs --check                              # validate CSV & verify words.js is in sync
node --test tests/*.test.mjs                                      # run all 45 unit & mock DOM/SW/Options/Safari tests
node tests/benchmark.mjs                                          # run cold/warm & ReDoS benchmark
node scripts/build-dist.mjs                                       # build dist/ folders + store zips + build-info.json & sync Xcode
npx web-ext lint --source-dir dist/firefox --warnings-as-errors   # lint Firefox AMO package
node tests/e2e-chrome.mjs                                         # run real-Chrome E2E smoke test
```

See [tradition_spelling.md](tradition_spelling.md) for a side-by-side comparison of Traditional Spelling vs Basic, Intermediate, and Advanced modes.

## License

CutSpel is released under the [MIT License](LICENSE). Copyright (c) 2026 Nucleics Pty Ltd.
