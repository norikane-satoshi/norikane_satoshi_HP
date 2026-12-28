import type { Metadata } from "next"
import type { ReactNode } from "react"
import { Minus, Plus } from "lucide-react"
import { languageAlternates } from "@/lib/i18n/locales"
import { StudioGallery, type StudioPhoto } from "./studio-gallery"

export const metadata: Metadata = {
  title: "スタジオ | のりかね映像設計室",
  description:
    "東京都文京区にある、のりかね映像設計室のグレーディングルームの写真と設備。マスターモニターは Sony BVM-HX3110、民生モニターは Sony BRAVIA 8 II です。",
  alternates: { canonical: "/studio", languages: languageAlternates("/studio") },
}

/** 設置済みのものだけを書く。 */
const EQUIPMENT: { label: string; name: string; size?: string; href?: string }[] = [
  {
    label: "マスターモニター",
    name: "Sony BVM-HX3110",
    size: "（30.5型）",
    href: "https://www.sony.jp/pro-monitor/products/BVM-HX3110/",
  },
  {
    label: "民生モニター",
    name: "Sony BRAVIA 8 II",
    size: "（55型）",
    href: "https://www.sony.jp/bravia/products/K-XR80M2/",
  },
  { label: "ソフトウェア", name: "DaVinci Resolve Studio" },
]

/** すべて 2400×1600。 */
const PHOTOS: StudioPhoto[] = [
  { src: "/hp/studio-room.jpg", alt: "スタジオの全景。グレーディング用の机の後ろに、立ち会い用のソファとテーブルがある" },
  { src: "/hp/studio-room-window.jpg", alt: "窓側から見たスタジオ。左に立ち会い用のソファとテーブル、右にグレーディング用の机がある" },
  { src: "/hp/studio-sofa.jpg", alt: "立ち会い用のソファとテーブル、コート掛け" },
  { src: "/hp/studio-desk.jpg", alt: "グレーディング用の机。右にマスターモニター、左に作業用のモニターが2台ある" },
  { src: "/hp/studio-client-view.jpg", alt: "お客様の席から見た正面。左の壁に民生モニター、右の机に作業用のモニターとマスターモニターがある" },
  { src: "/hp/studio-coffee.jpg", alt: "コーヒーのドリッパーとケトル" },
]

function StudioRow({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details open className="hp-rule-bottom group">
      <summary className="hp-plain-link flex min-h-16 cursor-pointer list-none items-center justify-between gap-6 [&::-webkit-details-marker]:hidden">
        <h2 className="hp-latin-italic text-[1.5rem]">{title}</h2>
        <Plus className="h-5 w-5 shrink-0 group-open:hidden" strokeWidth={1.25} aria-hidden="true" />
        <Minus className="hidden h-5 w-5 shrink-0 group-open:block" strokeWidth={1.25} aria-hidden="true" />
      </summary>
      <div className="pb-10 pt-2 text-[clamp(0.9375rem,1.25vw,1.125rem)] leading-[2.05] tracking-[0.05em] text-hp md:px-[15%] md:pb-12">
        {children}
      </div>
    </details>
  )
}

export default function StudioPage() {
  return (
    <div className="-mb-16">
      <div className="hp-section-shell pb-[clamp(3.5rem,7vw,7rem)] pt-[clamp(3rem,6vw,6rem)]">
        <div className="hp-section-heading-row">
          <h1 className="hp-latin-display">Studio</h1>
        </div>
        <StudioRow title="Info">
          <p>東京都文京区のグレーディングルームです。</p>
          <p>立ち会いでお越しの際は、コーヒーでおもてなしします。ベランダで喫煙も可能です。</p>
        </StudioRow>
        <StudioRow title="Equipment">
          <dl className="grid gap-x-8 gap-y-4 md:grid-cols-[max-content_minmax(0,1fr)] md:gap-y-2">
            {EQUIPMENT.map(({ label, name, size, href }) => (
              <div key={label} className="md:contents">
                <dt className="text-hp-muted">{label}</dt>
                <dd>
                  {href ? (
                    <a href={href} target="_blank" rel="noopener noreferrer" className="hp-text-link">
                      {name}
                    </a>
                  ) : (
                    name
                  )}
                  {size}
                </dd>
              </div>
            ))}
          </dl>
        </StudioRow>
      </div>
      <StudioGallery photos={PHOTOS} />
    </div>
  )
}
