import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { useTypedCommandsStore } from "@/store/useTypedCommandsStore";

/** Asked from Settings › Terminal and from Mod+K. */
export function ClearTypedCommands() {
  const clearing = useTypedCommandsStore((s) => s.clearing);
  const clear = useTypedCommandsStore((s) => s.clear);
  return (
    <ConfirmDialog
      open={clearing}
      onOpenChange={(open) => useTypedCommandsStore.setState({ clearing: open })}
      title="Clear the typed commands?"
      description="Forget every command remembered from your terminals? They are no longer suggested. The shells' own histories, on the servers, stay as they are. This cannot be undone."
      confirmLabel="Clear"
      variant="destructive"
      testId="typed-commands-clear-dialog"
      onConfirm={clear}
    />
  );
}
