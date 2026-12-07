import {
  chatWorkbenchLayoutSchema,
  collectChatGroups,
  type ChatGroupNode,
  type ChatWorkbenchLayout,
} from "./chat-workbench"
import {
  savedWorkspaceLayoutSchema,
  type SavedWorkspaceLayout,
  type SavedWorkspaceLayoutNode,
} from "./saved-workspaces"

export function chatWorkbenchToSavedWorkspace(input: ChatWorkbenchLayout): SavedWorkspaceLayout {
  const layout = chatWorkbenchLayoutSchema.parse(input)
  let paneSequence = 0
  const convert = (node: ChatGroupNode): SavedWorkspaceLayoutNode => {
    if (node.type === "split") {
      return {
        type: "split",
        id: node.id,
        direction: node.direction,
        sizes: [...node.sizes],
        children: node.children.map(convert),
      }
    }
    return {
      type: "tabs",
      id: node.id,
      activePaneId: paneId(++paneSequence),
      panes: node.chatIds.map((chatId, index) => {
        const id = index === 0 ? paneId(paneSequence) : paneId(++paneSequence)
        return { id, binding: { type: "chat", chatId } }
      }),
    }
  }
  const root = convert(layout.root)
  setActivePaneIds(root, layout)
  return savedWorkspaceLayoutSchema.parse({ version: 1, root })
}

function setActivePaneIds(node: SavedWorkspaceLayoutNode, layout: ChatWorkbenchLayout): void {
  if (node.type === "split") {
    node.children.forEach((child) => setActivePaneIds(child, layout))
    return
  }
  const source = collectChatGroups(layout.root).find((group) => group.id === node.id)
  const active = node.panes.find(
    (pane) => pane.binding.type === "chat" && pane.binding.chatId === source?.activeChatId,
  )
  if (active) node.activePaneId = active.id
}

function paneId(sequence: number): string {
  return `workbench-chat-pane-${sequence}`
}
