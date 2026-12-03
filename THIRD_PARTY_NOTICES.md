# Third-party components and distribution notices

The Apache-2.0 license in [LICENSE](LICENSE) applies to original Sovereign Code Runtime material. It does not replace the licenses or copyrights of third-party software, data, tools, or platform runtimes. Preserve upstream notices when redistributing their material. [NOTICE](NOTICE) identifies the original project; the evidence below identifies dependencies separately.

## Source dependency inventory

[licenses/dependency-inventory.json](licenses/dependency-inventory.json) records package names, exact versions, declared licenses, public source locations, and available license-text evidence. It includes 699 npm package-version records from the current pnpm dependency report, 524 external Cargo records, 162 Android `debugRuntimeClasspath` components, and the pinned Fluent UI System Icons source asset. The npm evidence was refreshed for the React renderer. The Cargo and Android records remain the original 2026-09-25 evidence; this frontend update did not re-resolve or revalidate those ecosystems. Maven entries without a license in their own POM are resolved through their published parent POMs where indicated.

The npm coverage is the graph reported by `pnpm licenses list --json` on Windows, including development dependencies. The inventory lists 66 lockfile resolutions absent from that report; they remain outside this license-text coverage and need review for other target distributions. One reported component, `tslib` 2.9.1, was absent from the hoisted installation: its license and copyright texts were obtained from its exact npm archive and checked against the registry's `dist.integrity`. That archive evidence does not claim the package is installed. This is a source-development inventory, not a binary-release bill of materials. It includes development tools and Cargo packages for platforms other than Windows. Android build plugins, the JDK, the Android SDK, operating-system components, and separately installed optional tools are outside that runtime-classpath inventory.

[licenses/third-party/](licenses/third-party/) preserves 578 distinct upstream license and notice texts, deduplicated by SHA-256 without rewriting copyright holders or attribution. Each inventory record links its available texts. Some exact package distributions declare a license but do not ship a top-level license text, or their text was unavailable in the local installation. The 19 npm records marked `declared-license-only` must be checked against their exact source archive if included in a binary redistribution; they have not silently been assigned a generic project copyright. This inventory is not a claim that every installer notice or source-delivery obligation has been completed.

## React renderer and icon assets

The refreshed npm inventory includes React / React DOM 19.3.1 (MIT), React Aria Components 1.22.1 with React Aria 3.53.1 and React Stately 3.51.0 (Apache-2.0), Lingui 6.12.0 (MIT), TanStack Query 5.108.4 (MIT), and react-markdown 10.1.0 (MIT), together with their reported transitive and development dependencies. Their license files are copied from the exact installed packages and deduplicated by digest. The inventory distinguishes the explicit archive or pinned-source exceptions from installed-package evidence.

Two newly encountered exact package versions remain declared-license-only: `@rolldown/binding-win32-x64-msvc` 1.2.19 and `client-only` 0.0.1. They declare MIT but their installed distributions did not provide a license text. No copyright holder or generic license text has been substituted. The exact source URLs and these gaps are recorded per component. The `saxes` 6.0.0 license was recovered from its published npm `gitHead`, `211fa0ebec9b628affc09219199639887174bfc3`, and is marked as pinned-source evidence.

The Fluent 16px Regular glyph subset in `apps/desktop/src/renderer/ui/icon-paths.ts` was generated from the SVG path data in [Microsoft Fluent UI System Icons](https://github.com/microsoft/fluentui-system-icons) at pinned upstream commit [a3de63245b4fa49c30e20d9838593a105affe774](https://github.com/microsoft/fluentui-system-icons/tree/a3de63245b4fa49c30e20d9838593a105affe774). It is covered by the MIT license, copyright © 2020 Microsoft Corporation. The unmodified upstream [LICENSE](https://github.com/microsoft/fluentui-system-icons/blob/a3de63245b4fa49c30e20d9838593a105affe774/LICENSE) is preserved in [licenses/third-party/69bc45dc42b9acb96a69823adbc6ae538374e3c0bde169b855b32c48eaaef52f.txt](licenses/third-party/69bc45dc42b9acb96a69823adbc6ae538374e3c0bde169b855b32c48eaaef52f.txt). The generated map also contains the pre-existing Sovereign Python icon; that project asset is not attributed to Fluent.

## Components requiring particular care

### Mozilla Public License 2.0

The resolved metadata includes `lightningcss` and its Windows platform package in the JavaScript build toolchain, and `cssparser`, `cssparser-macros`, `dtoa-short`, `option-ext`, and `selectors` in the Cargo graph. Their exact versions and source archive locations are in the inventory.

When distributing MPL-covered executable material, make the corresponding covered source available under the MPL and tell recipients how to obtain it. Modifications to covered files retain the relevant source-license obligations. The presence of a file-scoped MPL dependency does not by itself relicense every independent Sovereign source file. Build-time use and inclusion in the shipped executable are different questions; inspect the actual release composition rather than treating this entire development inventory as shipped code.

Authoritative reference: https://www.mozilla.org/en-US/MPL/2.0/FAQ/

### Creative Commons data and attribution

`caniuse-lite` 1.0.30001809 declares CC-BY-4.0 and contains browser-support data associated with the Can I Use project. `spdx-exceptions` 2.5.0 declares CC-BY-3.0 and contains SPDX license-exception data. `spdx-license-ids` 3.0.23 declares CC0-1.0. Preserve the applicable attribution, license references, and change indications when distributing their covered data. This repository's license-evidence copies do not modify those upstream texts or claim ownership of the underlying data.

Projects and license references:

- https://github.com/browserslist/caniuse-lite
- https://github.com/jslicense/spdx-exceptions.js
- https://github.com/jslicense/spdx-license-ids
- https://creativecommons.org/licenses/by/4.0/
- https://creativecommons.org/licenses/by/3.0/
- https://creativecommons.org/publicdomain/zero/1.0/

## Binary files included with the source

The Android Gradle wrapper JAR is a bootstrap tool, not the Sovereign Android application. Its SHA-256 is `81a82aaea5abcc8ff68b3dfcb58b3c3c429378efd98e7433460610fecd7ae45f`, matching the published Gradle 8.13 wrapper checksum. The wrapper configuration requests the Gradle 8.14.4 distribution; wrapper-JAR version and selected distribution version are recorded separately rather than asserted to be identical. The JAR's own embedded license is preserved verbatim in [licenses/gradle-wrapper-LICENSE.txt](licenses/gradle-wrapper-LICENSE.txt).

Checksum source: https://gradle.org/release-checksums/

The small application icon is a project asset, not a screenshot of a user's desktop. Source distributions must not include personal screenshots, runtime databases, credentials, browser profiles, signing private keys, installed packages, or developer recovery records.

## Optional tools and packaged releases

Serena is an optional, separately installed semantic-analysis sidecar. The currently documented integration pins `serena-agent==1.7.0`; it is not vendored into the Runtime Host bundle. Reassess the exact tool version's license before an upgrade or redistribution. The official tunnel client and Docker-backed execution are also separate components whose distribution conditions are not replaced by Sovereign's license.

For each installer, portable package, or Android APK, identify the actual shipped dependencies and retain their notices. In particular, a bundled Node.js or Electron runtime has its own license and embedded third-party notices; operating-system WebView2 use is distinct from redistribution of a WebView2 runtime. A source inventory cannot substitute for checking those exact artifacts. Any MPL covered-source delivery, Creative Commons attribution, notice propagation, or other component-specific requirement must be satisfied for the release being distributed.
