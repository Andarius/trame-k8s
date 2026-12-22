# trame-k8s

A Kubernetes plugin for [Trame](https://github.com/Andarius/trame). It shows the workloads of your kube contexts as cluster columns, or as force graphs:

- **Infra:** cluster → group or namespace → workload. A group spanning several namespaces keeps each namespace with two or more of its workloads as a hub of its own.
- **Apps:** the same app across clusters, with version drift highlighted.
- **Traffic:** hosts → workloads → what their env points at.
- **Capacity:** cluster → node → pod.

## Use

It runs as its own program beside Trame. With a Trame checkout at `../trame` (or `TRAME`), `npm ci` done in its `app/web`, and Trame running:

```bash
just install          # build, install and start it; reload Trame's page for the frontend
just install --fast   # quicker build, for trying a change
```

To update, `git pull` and run `just install` again: Trame keeps running. If the new version does not start, the previous one is put back and the command says why. Trame's "Update now" does not update this plugin. More in Trame's [plugin docs](https://andarius.github.io/trame/plugins/).

It can also be compiled into Trame. List this repo's path relative to the checkout (here `~/Projects/Work/trame-k8s` next to `~/Projects/trame`):

```bash
echo '{ "plugins": ["../Work/trame-k8s"] }' > plugins.local.json
just plugins   # composes src/mod.rs into trame-local and web/ into the plugins bundle
just dev       # or rebuild and restart your Trame build
```

Enable it under Plugins, then pick the contexts to poll with the **+** beside *Clusters* in its sidebar; nothing is polled until one is ticked. Each context can be filed under a Trame project, which groups the sidebar by project with its icon.

The sidebar column beside the rail picks the clusters to show, a group, and whether system namespaces or only issues are shown. The toolbar holds the view and the search, which is GitHub-like: words match name, namespace, cluster, group, image and host; `cluster:`, `ns:`, `group:`, `kind:`, `image:`, `host:`, `tech:` (a tool like `postgresql`, or a kind like `db`, `cache`, `queue`, `monitoring`) and `is:` (`ready`, `rolled`, `degraded`, `down`, `zero`) narrow a field; `-` excludes; quote a value with spaces. Focusing the empty box lists every qualifier, and a qualifier lists its values. Double-clicking a graph node adds it to the search.

The backend runs `kubectl --context=<ctx> get … -A -o json` per context, from the plugin process (30 s timeout per call). It uses your kubeconfig and is read-only. Gateway API `HTTPRoute`s are read when the CRD exists.

- **Logos** resolve in this order: a settings override (`name`, `ns/name`, `context/ns/name`, or a context; `*` matches within a segment, an exact key wins), then a `trame.dev/logo: <slug>` annotation, then a guess from the image name. Logos are [simple-icons](https://simpleicons.org) slugs, fetched once through the plugin and cached.
- **Dependency edges** (Traffic view) come from plain `env[].value` entries that name a Service. `envFrom`, Secrets and ConfigMaps are not read.

`src/mod.rs` is the backend (it reaches Trame only through `crate::plugins::api`: the `trame-plugin` crate in `src/main.rs`, Trame itself when compiled in); `web/index.ts` is the frontend (via `@trame/web-api`). Nothing is written to the database.

The graphs have two views over the same forces (`web/graph-forces.ts`): `GraphSvg.tsx` in the browser, `GraphCanvas.tsx` in the desktop app, which has no DOM.

## Test

The plugin uses Trame's own gates. `TRAME` points at the Trame checkout (default `../trame`), with the plugin composed into it:

```bash
just hooks   # pre-commit runs `just lint`
just lint    # rustfmt (Trame's rustfmt.toml), oxlint (Trame's .oxlintrc.json), bun tests (import boundary, version, search, graph)
just check   # lint, then the Rust unit tests as its own program and compiled into Trame, clippy and the web typecheck
```

The web side uses Trame's components (`Button`, `TextInput`, `IconButton`, `ErrorNote`, `Modal`, `MenuRow`, `Select`) from `@trame/web-api` rather than its own styles. Pure logic (`search.ts`, `graph-model.ts`, `patterns.ts`) imports nothing from Trame, so the bun tests run without it.

## Release

Bump `VERSION` in `version.ts` and `src/mod.rs`, and `version` in `Cargo.toml`, merge, then push a matching tag (`git tag v0.2.0 && git push origin v0.2.0`). The release workflow refuses a tag that differs from `VERSION` and publishes a GitHub release with generated notes; Trame then shows "Update available" for older installs.
