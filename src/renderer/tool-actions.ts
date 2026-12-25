import { CheckIcon, FileTextIcon, FolderIcon, GlobeIcon, MagnifyingGlassIcon, PencilSimpleIcon, TerminalWindowIcon } from "@phosphor-icons/react";

const toolActions = [
  { names: ["bash", "shell", "exec", "exec_command", "run_command", "terminal"], label: "desk.actionCommand", icon: TerminalWindowIcon },
  { names: ["read", "read_file"], label: "desk.actionRead", icon: FileTextIcon },
  { names: ["write", "write_file"], label: "desk.actionWrite", icon: FileTextIcon },
  { names: ["edit", "edit_file", "apply_patch"], label: "desk.actionEdit", icon: PencilSimpleIcon },
  { names: ["find", "ls", "list_directory", "glob"], label: "desk.actionFind", icon: FolderIcon },
  { names: ["grep", "search", "web_search"], label: "desk.actionSearch", icon: MagnifyingGlassIcon },
  { names: ["browser", "web_fetch", "fetch"], label: "desk.actionBrowse", icon: GlobeIcon },
  { names: ["work_handoff"], label: "desk.actionHandoff", icon: CheckIcon },
] as const;
export function actionFor(name: string) {
  return toolActions.find(action => action.names.some(alias => alias === name.toLowerCase()));
}
