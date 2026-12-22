/**
 * Progressive-preview gate for `createDemoWorld`: while the world is still building, frames are drawn after each
 * finished stage, but a stage's objects are only shown once `renderer.compileAsync` has built their pipelines
 * (then `commit()`). Children added to `root` since the last commit are hidden for the frame (`hide()` before the
 * render, `restore()` after), so a preview frame never compiles a half-added stage synchronously.
 */
export function createStageGate(root: { children: readonly { visible: boolean }[] }) {
  let staged = new Set(root.children)
  const hidden: { visible: boolean }[] = []
  return {
    commit() {
      staged = new Set(root.children)
    },
    hide() {
      for (const c of root.children) {
        if (c.visible && !staged.has(c)) {
          c.visible = false
          hidden.push(c)
        }
      }
    },
    restore() {
      for (const c of hidden) c.visible = true
      hidden.length = 0
    }
  }
}
