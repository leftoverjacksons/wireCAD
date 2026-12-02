import { defineConfig } from 'vitest/config';

/**
 * Two projects: the unit suite, which never touches the kernel, and the kernel
 * suite, which loads the real OpenCASCADE build once and evaluates nodes with
 * it. The kernel files share one worker without isolation so that loading
 * happens once per run; see `src/testing/kernel.ts`.
 */
export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts'],
          exclude: ['src/**/*.kernel.test.ts'],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: 'kernel',
          include: ['src/**/*.kernel.test.ts'],
          globalSetup: ['src/testing/kernel-setup.ts'],
          pool: 'forks',
          isolate: false,
          fileParallelism: false,
          // One worker is a different pool shape, so it runs as its own group,
          // after the unit suite.
          sequence: { groupOrder: 1 },
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
