export default {
  resolve: { preserveSymlinks: process.platform === 'win32' },
  test: {
    include: ['src/**/*.test.ts'],
    // Starting all jsdom workers together on Windows can exhaust the test and worker startup timeouts.
    ...(process.platform === 'win32' && { maxWorkers: 2 }),
  },
}
