"use client"

import { cn } from "../../../lib/utils"
import { motion, AnimatePresence, useMotionValue, useTransform, animate } from "motion/react"
import { useCallback, useEffect, useRef, useState } from "react"

interface PreviewUrlInputProps {
  baseHost: string | null
  currentPath: string
  onPathChange: (path: string) => void
  isLoading?: boolean
  className?: string
  variant?: "default" | "mobile"
}

export function PreviewUrlInput({
  baseHost,
  currentPath,
  onPathChange,
  isLoading = false,
  className,
  variant = "default",
}: PreviewUrlInputProps) {
  const [isEditing, setIsEditing] = useState(false)
  const [inputValue, setInputValue] = useState("")
  const inputRef = useRef<HTMLInputElement>(null)

  const progress = useMotionValue(0)
  const width = useTransform(progress, [0, 100], ["0%", "100%"])
  const glowOpacity = useTransform(progress, [0, 95, 100], [1, 1, 0])
  const animationRef = useRef<ReturnType<typeof animate> | null>(null)

  useEffect(() => {
    if (isLoading) {
      progress.jump(0)

      animationRef.current = animate(progress, 90, {
        duration: 12,
        ease: [0.1, 0.4, 0.2, 1],
      })

      const timeoutId = setTimeout(() => {
        animationRef.current?.stop()
        animationRef.current = animate(progress, 100, {
          duration: 0.15,
          ease: "easeOut",
        })
      }, 15_000)

      return () => {
        clearTimeout(timeoutId)
        animationRef.current?.stop()
      }
    } else {
      animationRef.current?.stop()

      animationRef.current = animate(progress, 100, {
        duration: 0.15,
        ease: "easeOut",
      })

      return () => {
        animationRef.current?.stop()
      }
    }
  }, [isLoading, progress])

  useEffect(() => {
    if (isEditing && inputRef.current) {
      const input = inputRef.current
      input.focus()

      const value = input.value
      const pathStartAfterSlash = 2

      if (currentPath === "/") {
        input.setSelectionRange(value.length, value.length)
      } else {
        input.setSelectionRange(pathStartAfterSlash, value.length)
      }
    }
  }, [isEditing, currentPath])

  const handleSubmit = useCallback(() => {
    let input = inputValue.trim()

    if (input.startsWith("~")) {
      input = input.slice(1)
    }

    let newPath = "/"
    try {
      if (input.startsWith("http://") || input.startsWith("https://")) {
        const url = new URL(input)
        newPath = url.pathname + url.search + url.hash
      } else if (input.includes(".") && input.includes("/")) {
        const slashIndex = input.indexOf("/")
        newPath = input.slice(slashIndex)
      } else if (input.startsWith("/")) {
        newPath = input
      } else {
        newPath = "/" + input
      }
    } catch {
      newPath = input.startsWith("/") ? input : "/" + input
    }

    if (!newPath) newPath = "/"

    if (newPath !== currentPath) {
      onPathChange(newPath)
    }
    setIsEditing(false)
  }, [inputValue, currentPath, onPathChange])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter") {
        e.preventDefault()
        handleSubmit()
      } else if (e.key === "Escape") {
        e.preventDefault()
        setInputValue(`~${currentPath}`)
        setIsEditing(false)
      }
    },
    [handleSubmit, currentPath],
  )

  const startEditing = useCallback(() => {
    setInputValue(`~${currentPath}`)
    setIsEditing(true)
  }, [currentPath])

  if (!baseHost) {
    return null
  }

  const sharedStyles =
    "font-mono text-xs rounded-md px-3 h-7 leading-7 w-full max-w-[350px] text-center"

  return (
    <div
      className={cn(
        "min-w-0 flex-1 text-center flex items-center justify-center relative",
        className,
      )}
    >
      <div className="relative max-w-[350px] w-full">
        {isEditing ? (
          <input
            ref={inputRef}
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={handleSubmit}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            className={cn(
              sharedStyles,
              variant === "mobile"
                ? "bg-muted shadow-[inset_0_1px_2px_rgba(0,0,0,0.06)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.2)] outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70 text-foreground"
                : "bg-background shadow-[inset_0_1px_2px_rgba(0,0,0,0.06)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.2)] outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70 text-foreground",
            )}
            placeholder="~/"
          />
        ) : (
          <button
            type="button"
            onClick={startEditing}
            className={cn(
              sharedStyles,
              variant === "mobile"
                ? "truncate text-muted-foreground hover:text-foreground transition-all cursor-pointer bg-muted hover:bg-muted/80 shadow-[inset_0_1px_2px_rgba(0,0,0,0.06)] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.2)] outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70"
                : "truncate text-muted-foreground hover:text-foreground transition-all cursor-pointer hover:bg-background hover:shadow-[inset_0_1px_2px_rgba(0,0,0,0.06)] dark:hover:shadow-[inset_0_1px_2px_rgba(0,0,0,0.2)] outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70",
            )}
          >
            ~{currentPath}
          </button>
        )}

        <AnimatePresence>
          {isLoading && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="absolute bottom-0 left-0 right-0 pointer-events-none z-0 rounded-md overflow-hidden"
            >
              <motion.div
                className="absolute -bottom-2 left-0 h-4"
                style={{
                  width,
                  opacity: glowOpacity,
                  background: "hsl(var(--primary) / 0.15)",
                  filter: "blur(4px)",
                }}
              />
              <motion.div
                className="absolute bottom-0 left-0 h-[0.5px] bg-primary/60"
                style={{ width }}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  )
}
