import type { TelescopeFolder, TelescopeSummary } from "../../api/telescope";

export type TelescopeFolderNode = {
  folder: TelescopeFolder;
  children: TelescopeFolderNode[];
  chats: TelescopeSummary[];
};

export function buildTelescopeFolders(folders: TelescopeFolder[], chats: TelescopeSummary[]) {
  const nodes = new Map<string, TelescopeFolderNode>();
  for (const folder of folders) nodes.set(folder.id, { folder, children: [], chats: [] });

  const rootChats: TelescopeSummary[] = [];
  for (const chat of chats) {
    const node = chat.folder_id ? nodes.get(chat.folder_id) : undefined;
    (node?.chats ?? rootChats).push(chat);
  }

  const roots: TelescopeFolderNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.folder.parent_id;
    const visited = new Set([node.folder.id]);
    let ancestor = parent ? nodes.get(parent) : undefined;
    while (ancestor && !visited.has(ancestor.folder.id)) {
      visited.add(ancestor.folder.id);
      const next = ancestor.folder.parent_id;
      ancestor = next ? nodes.get(next) : undefined;
    }
    const parentNode = !ancestor && parent ? nodes.get(parent) : undefined;
    (parentNode?.children ?? roots).push(node);
  }
  return { roots, rootChats };
}

/** Папки с подключёнными чатами и папки, созданные в Телескопе (даже пустые). */
export function onlyLinkedFolders(nodes: TelescopeFolderNode[]): TelescopeFolderNode[] {
  return nodes.flatMap((node) => {
    const children = onlyLinkedFolders(node.children);
    return node.folder.linked || node.chats.length || children.length ? [{ ...node, children }] : [];
  });
}

export function folderOptions(nodes: TelescopeFolderNode[], level = 0): { folder: TelescopeFolder; level: number }[] {
  return nodes.flatMap(({ folder, children }) => [
    { folder, level }, ...folderOptions(children, level + 1),
  ]);
}
