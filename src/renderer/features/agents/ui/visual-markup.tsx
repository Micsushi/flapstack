import { useEffect, useRef, useState, type PointerEvent, type RefObject } from "react"
import { Button } from "../../../components/ui/button"

type Point = { x: number; y: number }
type Stroke = { color: string; points: Point[] }

function drawMarks(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  strokes: Stroke[],
) {
  const line = Math.max(2, Math.min(width, height) * 0.008)
  context.lineCap = "round"
  context.lineJoin = "round"
  for (const { points, color } of strokes) {
    const start = points[0]!
    context.beginPath()
    context.moveTo(start.x * width, start.y * height)
    if (points.length === 1) context.lineTo(start.x * width + 0.01, start.y * height)
    for (let index = 1; index < points.length; index++) {
      const { x, y } = points[index]!
      context.lineTo(x * width, y * height)
    }
    context.lineWidth = line * 1.6
    context.strokeStyle = "#171717"
    context.stroke()
    context.lineWidth = line
    context.strokeStyle = color
    context.stroke()
  }
}

export function VisualMarkup({
  imageRef,
  filename = "image.png",
  onAttach,
  onClose,
}: {
  imageRef?: RefObject<HTMLImageElement | null>
  filename?: string
  onAttach?: (file: File) => void
  onClose: () => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const penColor = useRef<HTMLInputElement>(null)
  const strokes = useRef<Stroke[]>([])
  const pointer = useRef<number | null>(null)
  const frame = useRef(0)
  const [color, setColor] = useState("#ffd34d")
  const [hasMarks, setHasMarks] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const paint = () => {
    const surface = canvas.current
    const context = surface?.getContext("2d")
    if (!surface || !context) return
    context.clearRect(0, 0, surface.width, surface.height)
    drawMarks(context, surface.width, surface.height, strokes.current)
  }
  useEffect(() => {
    penColor.current?.focus()
    const surface = canvas.current
    if (!surface) return
    const observer = new ResizeObserver(() => {
      const { width, height } = surface.getBoundingClientRect()
      if (!width || !height) return
      const scale = Math.min(window.devicePixelRatio || 1, 2048 / Math.max(width, height))
      surface.width = Math.max(1, Math.round(width * scale))
      surface.height = Math.max(1, Math.round(height * scale))
      paint()
    })
    observer.observe(surface)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame.current)
    }
  }, [])

  const draw = (event: PointerEvent<HTMLCanvasElement>) => {
    const surface = event.currentTarget
    const { left, top, width, height } = surface.getBoundingClientRect()
    if (!width || !height) return
    const point = {
      x: Math.max(0, Math.min(1, (event.clientX - left) / width)),
      y: Math.max(0, Math.min(1, (event.clientY - top) / height)),
    }
    if (event.type === "pointerdown") {
      if (pointer.current !== null || event.button !== 0 || saving) return
      surface.setPointerCapture(event.pointerId)
      pointer.current = event.pointerId
      strokes.current.push({ color, points: [point] })
      setHasMarks(true)
    } else {
      if (pointer.current !== event.pointerId) return
      const points = strokes.current.at(-1)?.points
      if (points && points.length < 10_000) points.push(point)
    }
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(paint)
  }

  const save = async (attach: boolean) => {
    const image = imageRef?.current
    if (!image?.naturalWidth || !strokes.current.length || saving) return
    setError(null)
    setSaving(true)
    try {
      const output = document.createElement("canvas")
      const scale = Math.min(1, 4096 / Math.max(image.naturalWidth, image.naturalHeight))
      output.width = Math.max(1, Math.round(image.naturalWidth * scale))
      output.height = Math.max(1, Math.round(image.naturalHeight * scale))
      const context = output.getContext("2d")
      if (!context) throw new Error("Canvas unavailable")
      context.drawImage(image, 0, 0, output.width, output.height)
      drawMarks(context, output.width, output.height, strokes.current)
      const name = `${filename.replace(/\.[^.]+$/, "")}-marked.png`
      if (attach && onAttach) {
        const blob = await new Promise<Blob | null>((resolve) =>
          output.toBlob(resolve, "image/png"),
        )
        if (!blob) throw new Error("Image encoding failed")
        onAttach(new File([blob], name, { type: "image/png" }))
        onClose()
      } else {
        if (!window.desktopApi?.saveFile) throw new Error("Save unavailable")
        const base64Data = output.toDataURL("image/png").split(",")[1]!
        await window.desktopApi.saveFile({
          filename: name,
          base64Data,
          filters: [{ name: "PNG image", extensions: ["png"] }],
        })
      }
    } catch {
      setError("Could not export the marked image.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="absolute inset-0 z-20" onClick={(event) => event.stopPropagation()}>
      <canvas
        ref={canvas}
        aria-label={imageRef ? "Draw on the image" : "Draw on the web preview"}
        className="absolute inset-0 size-full touch-none cursor-crosshair"
        onPointerDown={draw}
        onPointerMove={draw}
        onPointerUp={(event) => {
          draw(event)
          pointer.current = null
        }}
        onLostPointerCapture={() => {
          pointer.current = null
        }}
      />
      <div
        aria-label="Drawing controls"
        role="group"
        className={`${imageRef ? "fixed bottom-4 max-w-[calc(100vw-1rem)]" : "absolute top-2 max-w-[calc(100%-1rem)]"} left-1/2 w-max -translate-x-1/2 space-y-1 rounded-lg border bg-popover p-1.5 text-popover-foreground shadow-lg`}
      >
        <div className="flex flex-wrap items-center gap-1">
          <input
            ref={penColor}
            type="color"
            aria-label="Pen color"
            className="size-7 cursor-pointer rounded border bg-background p-0.5"
            value={color}
            onChange={(event) => setColor(event.target.value)}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!hasMarks || saving}
            onClick={() => {
              pointer.current = null
              strokes.current.pop()
              setHasMarks(strokes.current.length > 0)
              paint()
            }}
          >
            Undo stroke
          </Button>
          {imageRef && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!hasMarks || saving}
              onClick={() => void save(false)}
            >
              Save marked image
            </Button>
          )}
          {onAttach && (
            <Button
              type="button"
              size="sm"
              disabled={!hasMarks || saving}
              onClick={() => void save(true)}
            >
              Add marked copy
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onClose}>
            Close drawing
          </Button>
        </div>
        {error && (
          <p role="alert" className="px-2 text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
    </div>
  )
}
