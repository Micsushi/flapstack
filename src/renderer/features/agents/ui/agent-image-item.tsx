"use client"

import { useState, useEffect, useCallback, useRef } from "react"
import { createPortal } from "react-dom"
import { X, ImageOff, ChevronLeft, ChevronRight, Copy, Download, Pencil } from "lucide-react"
import { IconSpinner } from "../../../components/ui/icons"
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
} from "../../../components/ui/context-menu"
import { Button } from "../../../components/ui/button"
import { VisualMarkup } from "./visual-markup"

interface ImageData {
  id: string
  filename: string
  url: string
}

interface AgentImageItemProps {
  id: string
  filename: string
  url: string
  isLoading?: boolean
  onRemove?: () => void
  onAttachMarked?: (file: File) => void
  /** All images in the group for gallery navigation */
  allImages?: ImageData[]
  /** Index of this image in the group */
  imageIndex?: number
}

export function AgentImageItem({
  id,
  filename,
  url,
  isLoading = false,
  onRemove,
  onAttachMarked,
  allImages,
  imageIndex = 0,
}: AgentImageItemProps) {
  const [isHovered, setIsHovered] = useState(false)
  const [hasError, setHasError] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [currentIndex, setCurrentIndex] = useState(imageIndex)
  const [isContextMenuOpen, setIsContextMenuOpen] = useState(false)
  const [isMarking, setIsMarking] = useState(false)
  const fullImage = useRef<HTMLImageElement>(null)
  const drawButton = useRef<HTMLButtonElement>(null)

  // Use allImages if provided, otherwise create single-image array
  const images = allImages || [{ id, filename, url }]
  const hasMultipleImages = images.length > 1
  const currentImage = images[currentIndex] || images[0]

  const handleImageError = () => {
    console.warn("[AgentImageItem] Failed to load image:", filename, url)
    setHasError(true)
  }

  const openFullscreen = () => {
    const index = images.findIndex((image) => image.id === id)
    setCurrentIndex(index === -1 ? imageIndex : index)
    setIsFullscreen(true)
  }

  const closeFullscreen = useCallback(() => {
    setIsMarking(false)
    setIsFullscreen(false)
  }, [])
  const closeMarkup = useCallback(() => {
    setIsMarking(false)
    requestAnimationFrame(() => drawButton.current?.focus())
  }, [])

  const goToPrevious = useCallback(
    (e?: React.MouseEvent) => {
      e?.stopPropagation()
      setCurrentIndex((prev) => (prev > 0 ? prev - 1 : images.length - 1))
    },
    [images.length],
  )

  const goToNext = useCallback(
    (e?: React.MouseEvent) => {
      e?.stopPropagation()
      setCurrentIndex((prev) => (prev < images.length - 1 ? prev + 1 : 0))
    },
    [images.length],
  )

  const handleCopyImage = useCallback(async () => {
    try {
      const imgUrl = (images[currentIndex] || images[0])?.url
      if (!imgUrl) return

      const img = new Image()
      img.crossOrigin = "anonymous"
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve()
        img.onerror = reject
        img.src = imgUrl
      })

      const canvas = document.createElement("canvas")
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      const ctx = canvas.getContext("2d")
      ctx?.drawImage(img, 0, 0)

      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("Failed to create blob"))),
          "image/png",
        )
      })
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })])
    } catch (err) {
      console.error("[AgentImageItem] Failed to copy image:", err)
    }
  }, [images, currentIndex])

  const handleSaveImage = useCallback(async () => {
    try {
      const image = images[currentIndex] || images[0]
      if (!image?.url) return

      // Use canvas to extract image data (avoids CSP issues with blob: URLs)
      const img = new Image()
      img.crossOrigin = "anonymous"
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve()
        img.onerror = reject
        img.src = image.url
      })

      const canvas = document.createElement("canvas")
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      const ctx = canvas.getContext("2d")
      ctx?.drawImage(img, 0, 0)

      const dataUrl = canvas.toDataURL("image/png")
      const base64Data = dataUrl.split(",")[1] || ""
      const filename = image.filename || "image.png"

      await window.desktopApi?.saveFile({
        base64Data,
        filename,
        filters: [
          { name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif"] },
          { name: "All Files", extensions: ["*"] },
        ],
      })
    } catch (err) {
      console.error("[AgentImageItem] Failed to save image:", err)
    }
  }, [images, currentIndex])

  // Handle keyboard navigation
  useEffect(() => {
    if (!isFullscreen) return

    const handleKeyDown = (e: KeyboardEvent) => {
      switch (e.key) {
        case "Escape":
          e.preventDefault()
          e.stopPropagation()
          if (isMarking) closeMarkup()
          else closeFullscreen()
          break
        case "ArrowLeft":
          if (hasMultipleImages && !isMarking) goToPrevious()
          break
        case "ArrowRight":
          if (hasMultipleImages && !isMarking) goToNext()
          break
      }
    }

    // Use capture phase to intercept before other handlers
    window.addEventListener("keydown", handleKeyDown, true)
    return () => window.removeEventListener("keydown", handleKeyDown, true)
  }, [
    isFullscreen,
    isMarking,
    hasMultipleImages,
    closeFullscreen,
    closeMarkup,
    goToPrevious,
    goToNext,
  ])

  return (
    <>
      <div
        className="relative size-[44px] border border-border/50 rounded-lg p-0.5"
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
      >
        {isLoading ? (
          <div className="w-full h-full flex items-center justify-center bg-muted rounded">
            <IconSpinner className="size-4 text-muted-foreground" />
          </div>
        ) : hasError ? (
          <div
            className="w-full h-full flex items-center justify-center bg-muted/50 rounded border border-destructive/20"
            title="Failed to load image"
          >
            <ImageOff className="size-4 text-destructive/50" />
          </div>
        ) : url ? (
          <button
            type="button"
            aria-label={`Open ${filename}`}
            className="block size-full rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
            onClick={openFullscreen}
          >
            <img
              src={url}
              alt={filename}
              className="size-full rounded object-cover"
              onError={handleImageError}
            />
          </button>
        ) : (
          <div className="w-full h-full bg-muted rounded flex items-center justify-center">
            <IconSpinner className="size-4 text-muted-foreground" />
          </div>
        )}

        {onRemove && (
          <button
            aria-label={`Remove ${filename}`}
            onClick={(e) => {
              e.stopPropagation()
              onRemove()
            }}
            className={`absolute -top-1.5 -right-1.5 size-4 rounded-full bg-background border border-border
                       flex items-center justify-center transition-[opacity,transform] duration-150 ease-out active:scale-[0.97] z-10
                       text-muted-foreground hover:text-foreground focus-visible:opacity-100
                       ${isHovered ? "opacity-100" : "opacity-0"}`}
            type="button"
          >
            <X className="size-3" />
          </button>
        )}
      </div>

      {/* Fullscreen overlay with gallery navigation - rendered via portal to escape stacking context */}
      {isFullscreen &&
        currentImage?.url &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Image preview"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/90"
            onClick={() => {
              if (!isContextMenuOpen && !isMarking) closeFullscreen()
            }}
          >
            {/* Close button */}
            <button
              onClick={closeFullscreen}
              className="absolute top-4 right-4 p-2 rounded-full bg-black/50 hover:bg-black/70 transition-colors text-white z-10"
              type="button"
              aria-label="Close fullscreen (Esc)"
            >
              <X className="size-6" />
            </button>
            {!isMarking && (
              <Button
                ref={drawButton}
                type="button"
                variant="secondary"
                size="sm"
                className="absolute right-16 top-4 z-10"
                onClick={(event) => {
                  event.stopPropagation()
                  setIsMarking(true)
                }}
              >
                <Pencil className="size-4" />
                Draw
              </Button>
            )}

            {/* Previous button */}
            {hasMultipleImages && !isMarking && (
              <button
                onClick={goToPrevious}
                className="absolute left-4 top-1/2 -translate-y-1/2 p-3 rounded-full bg-black/50 hover:bg-black/70 transition-colors text-white z-10"
                type="button"
                aria-label="Previous image (←)"
              >
                <ChevronLeft className="size-8" />
              </button>
            )}

            {/* Image with context menu */}
            <div className="relative" onClick={(event) => event.stopPropagation()}>
              <ContextMenu onOpenChange={setIsContextMenuOpen}>
                <ContextMenuTrigger asChild>
                  <img
                    ref={fullImage}
                    src={currentImage.url}
                    alt={currentImage.filename}
                    className="max-w-[90vw] max-h-[85vh] object-contain"
                    onClick={(e) => e.stopPropagation()}
                  />
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuItem onClick={handleCopyImage}>
                    <Copy className="size-4 mr-2" />
                    Copy Image
                  </ContextMenuItem>
                  <ContextMenuItem onClick={handleSaveImage}>
                    <Download className="size-4 mr-2" />
                    Save Image
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
              {isMarking && (
                <VisualMarkup
                  imageRef={fullImage}
                  filename={currentImage.filename}
                  onClose={closeMarkup}
                  onAttach={
                    onAttachMarked &&
                    ((file) => {
                      onAttachMarked(file)
                      closeFullscreen()
                    })
                  }
                />
              )}
            </div>

            {/* Next button */}
            {hasMultipleImages && !isMarking && (
              <button
                onClick={goToNext}
                className="absolute right-4 top-1/2 -translate-y-1/2 p-3 rounded-full bg-black/50 hover:bg-black/70 transition-colors text-white z-10"
                type="button"
                aria-label="Next image (→)"
              >
                <ChevronRight className="size-8" />
              </button>
            )}

            {/* Image counter and dots */}
            {hasMultipleImages && !isMarking && (
              <div className="absolute bottom-6 left-1/2 -translate-x-1/2 flex flex-col items-center gap-3">
                {/* Dots indicator */}
                <div className="flex gap-2">
                  {images.map((_, idx) => (
                    <button
                      key={idx}
                      onClick={(e) => {
                        e.stopPropagation()
                        setCurrentIndex(idx)
                      }}
                      className={`size-2 rounded-full transition-all ${
                        idx === currentIndex
                          ? "bg-white scale-125"
                          : "bg-white/40 hover:bg-white/60"
                      }`}
                      type="button"
                      aria-label={`Go to image ${idx + 1}`}
                    />
                  ))}
                </div>
                {/* Counter text */}
                <span className="text-white/70 text-sm">
                  {currentIndex + 1} / {images.length}
                </span>
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  )
}
