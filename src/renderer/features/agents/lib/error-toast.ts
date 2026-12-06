import { toast } from "sonner"

export function copyProviderErrorDetails(details: string): void {
  const clipboard = navigator.clipboard
  const reportFailure = () => toast.error("Could not copy error details")
  if (!clipboard) {
    reportFailure()
    return
  }
  void clipboard
    .writeText(details)
    .then(() => toast.success("Error details copied to clipboard"))
    .catch(reportFailure)
}

export function showProviderErrorToast(
  title: string,
  description: string | undefined,
  context?: Record<string, unknown>,
) {
  const message = description || "An unexpected error occurred"
  const errorDetails = [
    `Error: ${message}`,
    `Timestamp: ${new Date().toISOString()}`,
    context ? `Context: ${JSON.stringify(context, null, 2)}` : null,
  ]
    .filter(Boolean)
    .join("\n")

  toast.error(title, {
    description: message.length > 300 ? message.slice(0, 300) + "..." : message,
    duration: 12000,
    action: {
      label: "Copy Error",
      onClick: () => copyProviderErrorDetails(errorDetails),
    },
  })
}
