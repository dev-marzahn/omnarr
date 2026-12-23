# Omnarr

- For product terms, use the [glossary](GLOSSARY.md). For installation, start with the [README](README.md#install).
- Before changing a component, locate its responsibilities in [Architecture](ARCHITECTURE.md). Follow the [contracts rule](CONTRIBUTING.md#the-contracts-rule), [workflow migration rules](CONTRIBUTING.md#changing-pipelinerun) and [engineering rules](CONTRIBUTING.md#engineering-rules) for the areas you touch.
- Before committing code, follow the [setup and commit checks](CONTRIBUTING.md#setup) and review the diff against the [coding standards](CODING_STANDARDS.md).
- Don't run the end-to-end scenarios (`bun run e2e`, `node e2e/run.ts <scenario>`) locally: [nightly](CONTRIBUTING.md#test-tiers) runs them.
