import { useState, useEffect, useCallback, useRef } from "react"
import { Input } from "../../ui/input"
import { Label } from "../../ui/label"
import { IconSpinner } from "../../../icons"
import { toast } from "sonner"
import { useIsNarrowScreen } from "./use-is-narrow-screen"
import { Button } from "../../ui/button"
import { RefreshCw } from "lucide-react"

interface DesktopUser {
  id: string
  email: string
  name: string | null
  imageUrl: string | null
  username: string | null
}

export function AgentsProfileTab() {
  const [user, setUser] = useState<DesktopUser | null>(null)
  const [fullName, setFullName] = useState("")
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const isNarrowScreen = useIsNarrowScreen()
  const savedNameRef = useRef("")

  const fetchUser = useCallback(async () => {
    setIsLoading(true)
    setLoadError(null)
    try {
      if (window.desktopApi?.getUser) {
        const userData = await window.desktopApi.getUser()
        setUser(userData)
        setFullName(userData?.name || "")
        savedNameRef.current = userData?.name || ""
      } else {
        throw new Error("Account profile is unavailable on this device.")
      }
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Failed to load account profile")
    } finally {
      setIsLoading(false)
    }
  }, [])

  const requestProfile = useCallback(() => {
    void fetchUser().catch(() => {
      setLoadError("Failed to load account profile")
      setIsLoading(false)
    })
  }, [fetchUser])

  useEffect(() => {
    requestProfile()
  }, [requestProfile])

  const handleBlurSave = useCallback(async () => {
    const trimmed = fullName.trim()
    if (trimmed === savedNameRef.current) return
    try {
      if (window.desktopApi?.updateUser) {
        const updatedUser = await window.desktopApi.updateUser({ name: trimmed })
        if (updatedUser) {
          setUser(updatedUser)
          savedNameRef.current = updatedUser.name || ""
          setFullName(updatedUser.name || "")
        }
      }
    } catch (error) {
      console.error("Error updating profile:", error)
      toast.error(error instanceof Error ? error.message : "Failed to update profile")
    }
  }, [fullName])

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <IconSpinner className="h-6 w-6" />
      </div>
    )
  }

  if (loadError) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="space-y-3 text-center">
          <p role="alert" className="text-sm text-destructive">
            Account profile unavailable: {loadError}
          </p>
          <Button variant="outline" onClick={requestProfile}>
            <RefreshCw className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
            Retry profile
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="p-6 space-y-6">
      <div className="space-y-2">
        {!isNarrowScreen && (
          <div className="flex items-center justify-between pb-3 mb-4">
            <h3 className="text-sm font-medium text-foreground">Account</h3>
          </div>
        )}
        <div className="bg-background rounded-lg border border-border overflow-hidden">
          <div className="flex items-center justify-between p-4">
            <div className="flex-1">
              <Label className="text-sm font-medium">Full Name</Label>
              <p className="text-sm text-muted-foreground">This is your display name</p>
            </div>
            <div className="flex-shrink-0 w-80">
              <Input
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                onBlur={() => {
                  void handleBlurSave().catch(() => toast.error("Failed to update profile"))
                }}
                className="w-full"
                placeholder="Enter your name"
              />
            </div>
          </div>

          <div className="flex items-center justify-between p-4 border-t border-border">
            <div className="flex-1">
              <Label className="text-sm font-medium">Email</Label>
              <p className="text-sm text-muted-foreground">Your account email</p>
            </div>
            <div className="flex-shrink-0 w-80">
              <Input value={user?.email || ""} disabled className="w-full opacity-60" />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
