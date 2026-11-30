export default {
  test: {
    env: { BROWSERSLIST_IGNORE_OLD_DATA: '1' },
    poolOptions: { threads: { singleThread: true } }
  }
}
