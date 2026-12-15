export type DashboardDoc = {
  /** Absolute path of the dashboard file. */
  path: string
  /** The pane's heading for this dashboard when it shows more than one. */
  label: string
  /** File text, or null when the file does not exist. */
  text: string | null
}

export type DashboardWorktree = {
  /** Top folder of the linked worktree the session works in, or null. */
  top: string | null
  /** True once the value was loaded from the store in this process. */
  isLoaded: boolean
}

declare module 'claude-code' {
  interface PluginState {
    dashboard: {
      docs: DashboardDoc[]
      /** Per dashboard path, the text the model saw last in this context window. */
      seen: Record<string, string | null>
      /** True once the model has the usage text in this context window. */
      briefed: boolean
      worktree: DashboardWorktree
      reminder: number
      dismissed: string[]
    }
  }
}
