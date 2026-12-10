// Command webbuild composes the page and bundles the client.
//
// ── WHY THIS IS GO AND NOT `web/build.mjs` ──────────────────────────────────
//
// It was 142 lines of Node driving esbuild — and esbuild is itself a Go program.
// Node was orchestrating a Go binary. Moving the orchestration into Go removes
// the last thing the BUILD needed a JavaScript runtime for.
//
// `tsc --noEmit` stays in `web/package.json` and still needs Node. That is
// irreducible: typechecking TypeScript requires the TypeScript compiler, which
// exists only as TypeScript. The difference is that a typecheck is a CHECK — it
// emits nothing, so a contributor without Node can still produce a correct
// build, which was not true before.
//
// The esbuild VERSION matches the one `web/package-lock.json` holds, so the web
// tests bundle exactly as this build does; internal/verify's
// TestBothEsbuildsAreTheSameVersion holds the two together.
//
//	go run ./cmd/webbuild            # build once
//	go run ./cmd/webbuild -watch     # rebuild on change
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/evanw/esbuild/pkg/api"

	"mikrodash/internal/pages"
)

// PAGES is every page with a renderer behind it, read from the one list.
//
// It was a literal here until 2026-09-01, which made it one of five places the
// same 26 keys were written down. `internal/pages` is the source now: a page
// missing there has no markup composed, no URL registered and no TypeScript
// entry, all from the same edit.
var PAGES = pages.Keys()

// head mirrors the live app's <head>. The external stylesheets and Chart.js are
// VENDORED in `web/public/`, served by the Go binary itself.
//
// ── THIS SAID THE OPPOSITE UNTIL 2026-08-27, AND IT WAS RIGHT THEN ──────────
//
// It read: "the external stylesheets are NOT copied: the Node app still serves
// them and the Go server proxies them, so both implementations share one copy
// rather than drifting apart." Correct while Node was running, and fatal the
// moment it stops — the SPA references EIGHT assets nobody would then serve, so
// it rendered unstyled with every chart dead. Found by running standalone and
// watching /vendor/tabler.min.css answer 502.
//
// The drift the old note guarded against is real but ended at cutover: there is
// no second implementation to drift from. Licences for everything vendored are
// in THIRD_PARTY_NOTICES.md, which had to exist before any of it was committed.
const head = `<!doctype html>
<html lang="en" data-bs-theme="dark">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <script src="/preflight.js"></script>
  <title>MikroDash</title>
  <link rel="stylesheet" href="/vendor/tabler.min.css"/>
  <link rel="stylesheet" href="/vendor/fonts/fonts.css"/>
  <link rel="stylesheet" href="/css/app-fonts.css"/>
  <link rel="stylesheet" href="/css/dashboard-grid.css"/>
  <link rel="stylesheet" href="/css/topology.css"/>
  <link rel="stylesheet" href="/app.css"/>
  <link rel="icon" type="image/png" href="/logo.png"/>
</head>
<body>
`

// tail closes the document.
//
// The Chart.js tag is a CLASSIC script, not a module: it has to define
// window.Chart BEFORE the deferred module below runs, and the Routing page reads
// it as a global.
const tail = `
<!-- Classic script, not a module: it has to define window.Chart BEFORE the
     deferred module below runs, and the Routing page reads it as a global. -->
<script src="/vendor/chart.umd.min.js"></script>
<script type="module" src="/app.js"></script>
</body>
</html>
`

// composeHTML assembles index.html.
//
// index.html is ASSEMBLED rather than authored: the shell and each page body
// are authored in web/src/ui/, one page-<key>.html per page, and composed here
// so there is one copy of each.
// shareTail loads the share shell instead of the app.
const shareTail = `
<script src="/vendor/chart.umd.min.js"></script>
<script src="/share.js"></script>
</body>
</html>
`

// composeShareHTML is the share link's document: the share frame
// (ui/share.html) holding the markup of every SHAREABLE page and of no
// other. A page an administrator cannot share is not in the document a
// visitor receives at all.
func composeShareHTML(ui string) (string, error) {
	frameB, err := os.ReadFile(filepath.Join(ui, "share.html"))
	if err != nil {
		return "", fmt.Errorf("reading the share frame: %w", err)
	}
	frame := string(frameB)
	if !strings.Contains(frame, "<!--PAGES-->") || !strings.Contains(frame, "<!--SHARE-CONFIG-->") {
		return "", fmt.Errorf("the share frame needs both the <!--PAGES--> and <!--SHARE-CONFIG--> markers")
	}
	var bodies []string
	for _, p := range PAGES {
		if !pages.IsShareable(p) {
			continue
		}
		b, err := os.ReadFile(filepath.Join(ui, "page-"+p+".html"))
		if err != nil {
			return "", fmt.Errorf("no markup for shareable page %q: %w", p, err)
		}
		bodies = append(bodies, string(b))
	}
	// /app.css answers only a signed-in browser; a share has no session, so
	// its document loads the same built file as /share.css, a share route.
	shareHead := strings.Replace(head, `href="/app.css"`, `href="/share.css"`, 1)
	if shareHead == head {
		return "", fmt.Errorf("the head no longer links /app.css; the share document cannot be styled")
	}
	return shareHead + strings.Replace(frame, "<!--PAGES-->", strings.Join(bodies, "\n"), 1) + shareTail, nil
}

func composeHTML(ui string) (string, error) {
	shellB, err := os.ReadFile(filepath.Join(ui, "shell.html"))
	if err != nil {
		return "", fmt.Errorf("reading the shell: %w", err)
	}
	shell := string(shellB)
	if !strings.Contains(shell, "<!--PAGES-->") {
		return "", fmt.Errorf("the shell has no <!--PAGES--> marker")
	}

	bodies := make([]string, 0, len(PAGES))
	for _, p := range PAGES {
		f := filepath.Join(ui, "page-"+p+".html")
		b, err := os.ReadFile(f)
		if err != nil {
			return "", fmt.Errorf("no markup for page %q: web/src/ui/page-%s.html is missing", p, p)
		}
		bodies = append(bodies, string(b))
	}

	return head + strings.Replace(shell, "<!--PAGES-->", strings.Join(bodies, "\n"), 1) + tail, nil
}

// ── THREE ENTRY POINTS, THREE DOCUMENTS ────────────────────────────────────
//
//	app.js        the dashboard, a module, deferred
//	login.js      the login page, served to a browser with NO SESSION
//	preflight.js  the <head> script, which must run BEFORE the body parses
//
// Not one bundle: `login.html` reaches an unauthenticated browser, and shipping
// the whole dashboard to one would both leak the app's shape and fail on its
// first line — there is no socket to open and no `/api/*` that would answer.
// `preflight` cannot be in `app.js` at all, because a module is deferred and
// both of the things preflight does have to happen before the first paint.
//
// FORMAT: `app.js` is an ESM module (index.html loads it with type="module").
// The other two are IIFEs — `login.html` and the shell load them as classic
// scripts, and preflight must be BLOCKING, which a module is not.
func appOpts(here, dist string) api.BuildOptions {
	return api.BuildOptions{
		EntryPoints: []string{filepath.Join(here, "src", "main.ts")},
		// RELATIVE TO `web/`, because that is where `npm run build` ran from and
		// esbuild writes the source path into a comment above each module. Without
		// this the bundles are correct but not byte-identical to the Node build —
		// every module comment reads `web/src/...` instead of `src/...`, which is a
		// 440-byte diff in app.js that means nothing and hides one that would.
		AbsWorkingDir: here,
		Bundle:        true,
		Format:        api.FormatESModule,
		Target:        api.ES2020,
		Outfile:       filepath.Join(dist, "app.js"),
		Sourcemap:     api.SourceMapLinked,
		Loader:        map[string]api.Loader{".html": api.LoaderText},
		LogLevel:      api.LogLevelInfo,
		Write:         true,
	}
}

// classic are the two classic scripts. Same target, NO SOURCEMAP — they are
// short, and a map for a file served to an unauthenticated browser is a file
// served to an unauthenticated browser.
//
// See `src/entry/README.md`: these are separate DOCUMENTS, not modules of the
// app, and several of the audits ask per-document questions. The directory name
// is what tells them apart, and they read this list rather than guessing.
var classic = []struct{ src, out string }{
	{"entry/login.ts", "login.js"},
	{"entry/preflight.ts", "preflight.js"},
	// The share link's shell: served to a browser with NO SESSION, at
	// /s/<token>. It bundles the shareable pages' modules and nothing of the
	// app's sign-in, settings or administration.
	{"entry/share.ts", "share.js"},
}

func classicOpts(here, dist string) []api.BuildOptions {
	out := make([]api.BuildOptions, 0, len(classic))
	for _, c := range classic {
		out = append(out, api.BuildOptions{
			EntryPoints:   []string{filepath.Join(here, "src", filepath.FromSlash(c.src))},
			AbsWorkingDir: here, // see appOpts
			Bundle:        true,
			Format:        api.FormatIIFE,
			Target:        api.ES2020,
			Outfile:       filepath.Join(dist, c.out),
			LogLevel:      api.LogLevelInfo,
			Write:         true,
		})
	}
	return out
}

func copyFile(src, dst string) error {
	b, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	return os.WriteFile(dst, b, 0o644)
}

// copyLocales copies web/locales/**/*.json into dist/locales, except the three
// English files, which are bundled into the JavaScript and never fetched. Both
// directories are created even when nothing is copied, so the server's paths
// always exist.
func copyLocales(here, dist string) error {
	src := filepath.Join(here, "locales")
	out := filepath.Join(dist, "locales")
	if err := os.MkdirAll(filepath.Join(out, "public"), 0o755); err != nil {
		return err
	}
	for _, sub := range []string{"", "public"} {
		entries, err := os.ReadDir(filepath.Join(src, sub))
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		for _, e := range entries {
			n := e.Name()
			if e.IsDir() || !strings.HasSuffix(n, ".json") || n == "en.json" || n == "en-go.json" {
				continue
			}
			if err := copyFile(filepath.Join(src, sub, n), filepath.Join(out, sub, n)); err != nil {
				return err
			}
		}
	}
	return nil
}

// fatal reports esbuild's own errors and stops.
//
// A build that printed its errors and exited 0 would be a build whose failure
// nothing notices — the same defect the gates in this repo are written to avoid.
func fatal(r api.BuildResult, what string) {
	if len(r.Errors) > 0 {
		fmt.Fprintf(os.Stderr, "webbuild: %s failed with %d error(s)\n", what, len(r.Errors))
		for _, e := range r.Errors {
			fmt.Fprintf(os.Stderr, "  %s\n", e.Text)
		}
		os.Exit(1)
	}
}

func main() {
	watch := flag.Bool("watch", false, "rebuild on change")
	dir := flag.String("dir", "web", "the web directory")
	flag.Parse()

	here, err := filepath.Abs(*dir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "webbuild:", err)
		os.Exit(1)
	}
	ui := filepath.Join(here, "src", "ui")
	dist := filepath.Join(here, "dist")

	if err := os.MkdirAll(dist, 0o755); err != nil {
		fmt.Fprintln(os.Stderr, "webbuild:", err)
		os.Exit(1)
	}
	html, err := composeHTML(ui)
	if err != nil {
		fmt.Fprintln(os.Stderr, "webbuild:", err)
		os.Exit(1)
	}
	if err := os.WriteFile(filepath.Join(dist, "index.html"), []byte(html), 0o644); err != nil {
		fmt.Fprintln(os.Stderr, "webbuild:", err)
		os.Exit(1)
	}
	if err := copyFile(filepath.Join(here, "public", "app.css"), filepath.Join(dist, "app.css")); err != nil {
		fmt.Fprintln(os.Stderr, "webbuild: copying app.css:", err)
		os.Exit(1)
	}
	if err := copyLocales(here, dist); err != nil {
		fmt.Fprintln(os.Stderr, "webbuild: copying locales:", err)
		os.Exit(1)
	}
	share, err := composeShareHTML(ui)
	if err != nil {
		fmt.Fprintln(os.Stderr, "webbuild:", err)
		os.Exit(1)
	}
	if err := os.WriteFile(filepath.Join(dist, "share.html"), []byte(share), 0o644); err != nil {
		fmt.Fprintln(os.Stderr, "webbuild:", err)
		os.Exit(1)
	}
	// login.html is markup in web/src/ui like the page bodies. It ships to dist
	// so the whole served document set comes from one directory.
	if err := copyFile(filepath.Join(ui, "login.html"), filepath.Join(dist, "login.html")); err != nil {
		fmt.Fprintln(os.Stderr, "webbuild: copying login.html:", err)
		os.Exit(1)
	}

	if *watch {
		ctx, cerr := api.Context(appOpts(here, dist))
		if cerr != nil {
			fmt.Fprintln(os.Stderr, "webbuild:", cerr)
			os.Exit(1)
		}
		if werr := ctx.Watch(api.WatchOptions{}); werr != nil {
			fmt.Fprintln(os.Stderr, "webbuild:", werr)
			os.Exit(1)
		}
		fmt.Println("watching")
		select {} // until interrupted, as `esbuild.context().watch()` did
	}

	fatal(api.Build(appOpts(here, dist)), "app.js")
	for _, o := range classicOpts(here, dist) {
		fatal(api.Build(o), filepath.Base(o.Outfile))
	}
	fmt.Println("built dist/")
}
