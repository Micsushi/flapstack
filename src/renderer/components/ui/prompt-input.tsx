"use client"
import { cn } from "../../lib/utils"
import React, { createContext, useContext, useState } from "react"

type PromptInputContextType = {
  isLoading: boolean
  value: string
  setValue: (_value: string) => void
  maxHeight: number | string
  onSubmit?: () => void
  disabled?: boolean
  selectedVariant?: {
    id: string
    name: string
  } | null
  contextItems?: React.ReactNode
}

const PromptInputContext = createContext<PromptInputContextType>({
  isLoading: false,
  value: "",
  setValue: () => {},
  maxHeight: 240,
  onSubmit: undefined,
  disabled: false,
  selectedVariant: null,
  contextItems: null,
})

function usePromptInput() {
  const context = useContext(PromptInputContext)
  if (!context) {
    throw new Error("usePromptInput must be used within a PromptInput")
  }
  return context
}

type PromptInputProps = {
  isLoading?: boolean
  value?: string
  onValueChange?: (_value: string) => void
  maxHeight?: number | string
  onSubmit?: () => void
  children: React.ReactNode
  className?: string
  selectedVariant?: {
    id: string
    name: string
  } | null
  contextItems?: React.ReactNode
}

function PromptInput({
  className,
  isLoading = false,
  maxHeight = 240,
  value,
  onValueChange,
  onSubmit,
  children,
  selectedVariant,
  contextItems,
}: PromptInputProps) {
  const [internalValue, setInternalValue] = useState(value || "")

  const handleChange = (newValue: string) => {
    setInternalValue(newValue)
    onValueChange?.(newValue)
  }

  return (
    <PromptInputContext.Provider
      value={{
        isLoading,
        value: value ?? internalValue,
        setValue: onValueChange ?? handleChange,
        maxHeight,
        onSubmit,
        selectedVariant,
        contextItems,
      }}
    >
      <div className={cn("flex flex-col gap-2", className)}>{children}</div>
    </PromptInputContext.Provider>
  )
}

type PromptInputActionsProps = React.HTMLAttributes<HTMLDivElement>

function PromptInputActions({ children, className, ...props }: PromptInputActionsProps) {
  return (
    <div className={cn("flex items-center gap-2", className)} {...props}>
      {children}
    </div>
  )
}

function PromptInputContextItems() {
  const { contextItems } = usePromptInput()

  if (!contextItems) return null

  return <>{contextItems}</>
}

export { PromptInput, PromptInputActions, PromptInputContextItems }
