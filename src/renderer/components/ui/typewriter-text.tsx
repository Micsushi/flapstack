"use client"

import { useState, useEffect, useRef, memo } from "react"
import { cn } from "../../lib/utils"

interface TypewriterTextProps {
  text: string
  placeholder?: string
  id?: string
  className?: string
  isJustCreated?: boolean
  showPlaceholder?: boolean
}

export const TypewriterText = memo(function TypewriterText({
  text,
  placeholder = "New workspace",
  id,
  className,
  isJustCreated = false,
  showPlaceholder = false,
}: TypewriterTextProps) {
  const [isTyping, setIsTyping] = useState(false)
  const [typedLength, setTypedLength] = useState(0)
  const [hasAnimated, setHasAnimated] = useState(false)
  const prevIdRef = useRef(id)
  const initialTextRef = useRef(text)

  useEffect(() => {
    if (id !== prevIdRef.current) {
      setIsTyping(false)
      setTypedLength(0)
      setHasAnimated(false)
      initialTextRef.current = text
      prevIdRef.current = id
    }
  }, [id, text])

  useEffect(() => {
    if (hasAnimated) return

    const textChanged = text !== initialTextRef.current
    if (isJustCreated && textChanged) {
      setIsTyping(true)
      setTypedLength(1)
      setHasAnimated(true)
    }
  }, [text, isJustCreated, hasAnimated])

  useEffect(() => {
    if (!isTyping || !text) return

    if (typedLength < text.length) {
      const timeout = setTimeout(() => {
        setTypedLength((prev) => prev + 1)
      }, 30)
      return () => clearTimeout(timeout)
    } else {
      setIsTyping(false)
    }
  }, [isTyping, typedLength, text])

  const hasRealName = text && text !== placeholder && text !== initialTextRef.current
  const isWaitingForName = isJustCreated && showPlaceholder && !hasAnimated && !hasRealName

  if (isWaitingForName && !text) {
    return <span className={cn("text-muted-foreground/50", className)}>{placeholder}</span>
  }

  if (!text || text === placeholder) {
    if (showPlaceholder) {
      return <span className={cn("text-muted-foreground/50", className)}>{placeholder}</span>
    }
    return <span className={className}></span>
  }

  if (!isTyping) {
    return <span className={className}>{text}</span>
  }

  const visibleText = text.slice(0, typedLength)

  return <span className={className}>{visibleText}</span>
})
