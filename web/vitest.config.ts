export default {
  resolve: { preserveSymlinks: process.platform === 'win32' },
  test: { include: ['src/**/*.test.ts'] },
}
