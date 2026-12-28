"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import Image from "next/image"
import { ChevronLeft, ChevronRight, X } from "lucide-react"
import { HP_MODAL_OVERLAY_Z_INDEX } from "@/components/hp/modal-layer"
import { useModal } from "@/components/hp/use-modal"

export type StudioPhoto = { src: string; alt: string }

const SWIPE_DISTANCE = 48
const CONTROL_CLASS = "hp-plain-link absolute flex h-14 w-14 items-center justify-center"

/** 画面の端から端まで隙間なく並べた写真。押すと拡大し、矢印キー・ボタン・横スワイプで送れる。 */
export function StudioGallery({ photos }: { photos: StudioPhoto[] }) {
  const [index, setIndex] = useState<number | null>(null)
  const open = index !== null
  const dialogRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const touchStartX = useRef<number | null>(null)
  const close = useCallback(() => setIndex(null), [])
  const move = useCallback(
    (step: number) =>
      setIndex((current) => (current === null ? null : (current + step + photos.length) % photos.length)),
    [photos.length],
  )

  useModal(open, close, { dialogRef, triggerRef, closeButtonRef })

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") move(-1)
      if (event.key === "ArrowRight") move(1)
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [move, open])

  return (
    <>
      <ul className="grid md:grid-cols-2 lg:grid-cols-3">
        {photos.map((photo, photoIndex) => (
          <li key={photo.src}>
            <button
              type="button"
              className="group relative block aspect-[3/2] w-full cursor-zoom-in overflow-hidden focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-[var(--text-primary)]"
              onClick={(event) => {
                triggerRef.current = event.currentTarget
                setIndex(photoIndex)
              }}
            >
              <Image
                src={photo.src}
                alt={photo.alt}
                fill
                sizes="(min-width: 1024px) 34vw, (min-width: 768px) 50vw, 100vw"
                className="hp-media-zoom object-cover"
              />
            </button>
          </li>
        ))}
      </ul>
      {index !== null
        ? createPortal(
            <div
              ref={dialogRef}
              role="dialog"
              aria-modal="true"
              aria-label="スタジオの写真"
              className="fixed inset-0 bg-[rgba(5,5,5,0.94)]"
              style={{ zIndex: HP_MODAL_OVERLAY_Z_INDEX }}
              onTouchStart={(event) => {
                touchStartX.current = event.touches.length === 1 ? event.touches[0].clientX : null
              }}
              onTouchEnd={(event) => {
                if (touchStartX.current === null) return
                const distance = event.changedTouches[0].clientX - touchStartX.current
                if (Math.abs(distance) > SWIPE_DISTANCE) move(distance > 0 ? -1 : 1)
                touchStartX.current = null
              }}
            >
              <div className="absolute inset-x-0 inset-y-16 md:inset-x-20 md:inset-y-14" onClick={close}>
                <Image
                  key={photos[index].src}
                  src={photos[index].src}
                  alt={photos[index].alt}
                  fill
                  sizes="100vw"
                  className="object-contain"
                />
              </div>
              <button ref={closeButtonRef} type="button" aria-label="閉じる" className={`${CONTROL_CLASS} right-2 top-1 md:right-4`} onClick={close}>
                <X className="h-6 w-6" strokeWidth={1.25} aria-hidden="true" />
              </button>
              <button type="button" aria-label="前の写真" className={`${CONTROL_CLASS} bottom-1 left-2 md:bottom-auto md:left-3 md:top-1/2 md:-translate-y-1/2`} onClick={() => move(-1)}>
                <ChevronLeft className="h-7 w-7" strokeWidth={1.25} aria-hidden="true" />
              </button>
              <button type="button" aria-label="次の写真" className={`${CONTROL_CLASS} bottom-1 right-2 md:bottom-auto md:right-3 md:top-1/2 md:-translate-y-1/2`} onClick={() => move(1)}>
                <ChevronRight className="h-7 w-7" strokeWidth={1.25} aria-hidden="true" />
              </button>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
