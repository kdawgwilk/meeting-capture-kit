# Contributing to meeting-capture-kit

Thanks for your interest in contributing to `meeting-capture-kit`!

## Setup

1. Ensure you have Node.js `>=20` and `pnpm >=10`.
2. Clone the repository and install dependencies:
   ```bash
   pnpm install
   ```
3. Run checks before opening a PR:
   ```bash
   pnpm typecheck
   pnpm build
   pnpm test
   ```

## Workspace Layout

- `packages/sdk`: Core Electron/Node TypeScript SDK (`meeting-capture-kit`).
- `packages/native`: Native OS capture, permission, and meeting-window inspection layer (`@meeting-capture-kit/native`).
- `examples/electron-recorder`: Reference Electron application for manual testing and dogfooding.
