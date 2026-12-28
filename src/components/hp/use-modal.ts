import { useEffect, type RefObject } from "react"

const FOCUSABLE_SELECTOR = "a[href], button:not([disabled]), [tabindex]:not([tabindex='-1'])"

type ModalRefs = {
  dialogRef: RefObject<HTMLElement | null>
  triggerRef: RefObject<HTMLElement | null>
  closeButtonRef: RefObject<HTMLElement | null>
}

/** モーダルが開いている間、背面のスクロールを止め、フォーカスを中に留め、Escape で閉じる。閉じたら元の場所へ戻す。 */
export function useModal(open: boolean, close: () => void, refs: ModalRefs) {
  const { dialogRef, triggerRef, closeButtonRef } = refs

  useEffect(() => {
    if (!open) return

    const previousOverflow = document.body.style.overflow
    const previousActiveElement =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const triggerElement = triggerRef.current
    document.body.style.overflow = "hidden"
    closeButtonRef.current?.focus()

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        close()
        return
      }
      if (event.key !== "Tab" || !dialogRef.current) return

      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      )
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!first || !last) {
        event.preventDefault()
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener("keydown", handleKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      document.removeEventListener("keydown", handleKeyDown)
      if (previousActiveElement?.isConnected) {
        previousActiveElement.focus()
      } else {
        triggerElement?.focus()
      }
    }
  }, [close, closeButtonRef, dialogRef, open, triggerRef])
}
