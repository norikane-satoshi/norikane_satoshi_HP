export type PressLink = {
  label: string
  href: string
}

/** 開催前の登壇。開催日（JST）まではノート欄で告知し、翌日から登壇記録に出す。 */
export type UpcomingTalk = {
  /** 開催日（JST, YYYY-MM-DD） */
  date: string
  /** ノート欄のカードに出す種別 */
  label: string
  /** 主催者の公式サムネイル（16:9） */
  thumbnailSrc: string
}

export type PressItem = {
  period: string
  title: string
  description: string
  links: PressLink[]
  upcoming?: UpcomingTalk
}

export type PressCategory = {
  title: string
  items: PressItem[]
}

export const PRESS_CATEGORIES: PressCategory[] = [
  {
    title: "登壇・セミナー",
    items: [
      {
        period: "2027年1月",
        title:
          "カラーグレーディングはAIにどこまで任せられる？ ― 現役カラリストが DaVinci Resolve で実演（デジタルスケープ）",
        description:
          "デジタルスケープ主催のセミナーに登壇。素材の整理、色空間の扱い、露出やカメラ間の色合わせを AI で事前に作った土台から、DaVinci Resolve で仕上げていく工程を実演し、何を AI に任せ、何が人の判断として残るのかを解説した。",
        links: [
          {
            label: "https://www.dsp.co.jp/event/270129_davinci_resolve",
            href: "https://www.dsp.co.jp/event/270129_davinci_resolve",
          },
        ],
        upcoming: {
          date: "2027-01-29",
          label: "セミナー",
          thumbnailSrc: "/notes/thumbnails/dsp-seminar-20270129.webp",
        },
      },
      {
        period: "2026年11月",
        title: "Inter BEE 2026 / ブラックマジックデザイン ブース（幕張メッセ）",
        description:
          "DaVinci Resolve Demonstration Theater で「DaVinci Resolve 21 デモンストレーション：AI時代のカラーグレーディング編」に登壇。DaVinci Resolve 21 の新機能を実演しながら、AI と組み合わせたカラーグレーディングの進め方を紹介した。",
        links: [
          {
            label: "https://jp.pronews.com/news/202611101728798627.html",
            href: "https://jp.pronews.com/news/202611101728798627.html",
          },
        ],
      },
      {
        period: "2026年10月",
        title:
          "プロフェッショナルから学ぶ DaVinci Resolve カラーグレーディングトレーニング（ブラックマジックデザイン）",
        description:
          "ブラックマジックデザイン主催の有償トレーニングで講師を担当。東京のオフィスでの講義と Zoom 配信を組み合わせ、コンフォーム、カラーマッチ、ルック作り、カラーパネルの使い方、AI アシスタントと DaVinci Resolve の連携までを 1 日かけて実演・解説した。",
        links: [
          {
            label: "https://jp.pronews.com/news/202610141019791446.html",
            href: "https://jp.pronews.com/news/202610141019791446.html",
          },
        ],
      },
      {
        period: "2024年11月",
        title: "Inter BEE 2024 / Imagica EMS スペシャルデイ（幕張メッセ）",
        description:
          "Blackmagic Design DaVinci Resolve シアターに登壇。「The Creative Color Grading：DRAMA — カラーグレーディングの分解とリライティング」として、ドラマ作品のカラーグレーディングを構成要素に分解し、リライティングの手法を実演解説した。",
        links: [
          {
            label: "https://www.imagica-ems.co.jp/event/interbee_241114/",
            href: "https://www.imagica-ems.co.jp/event/interbee_241114/",
          },
        ],
      },
      {
        period: "2024年9月",
        title:
          "Color by IMAGICA「HBO CAS Screening / In-Camera VFX / Grading Demo」（竹芝メディアスタジオ）",
        description:
          "ZEISS・日本映画撮影監督協会との共催イベントで、インカメラVFXのプレゼンテーションと、ARRI AMIRA 撮影作品のカラーグレーディングデモンストレーションを担当した。",
        links: [
          {
            label: "https://www.imagica-ems.co.jp/event/cbi_event_hbo-cas_240927/",
            href: "https://www.imagica-ems.co.jp/event/cbi_event_hbo-cas_240927/",
          },
        ],
      },
      {
        period: "2024年11月",
        title: "バーチャルプロダクション撮影体験イベント（FACTORY ANZEN STUDIO）",
        description:
          "Imagica EMS・日本映画撮影監督協会・日本映画テレビ照明協会の共催イベントに VP カラークリエイターとして参加。リアルタイムカラーマネジメントを担当し、メディア合同取材会にも登壇した。",
        links: [
          {
            label: "https://videosalon.jp/report/imagicaems_vp_event/",
            href: "https://videosalon.jp/report/imagicaems_vp_event/",
          },
        ],
      },
      {
        period: "2025年5月",
        title: "DaVinci Resolve カラーグレーディング トレーニング講師（ブラックマジックデザイン）",
        description:
          "DaVinci Resolve 認定トレーナーとして、他ソフトからのコンフォーム・ショットマッチング・クリエイティブグレーディングなど実務テクニックを少人数セミナーで指導した。",
        links: [
          {
            label: "https://jp.pronews.com/news/202504221602598281.html",
            href: "https://jp.pronews.com/news/202504221602598281.html",
          },
        ],
      },
    ],
  },
  {
    title: "メディア掲載・事例紹介",
    items: [
      {
        period: "2021年",
        title: "デジタルスケープ「映像を作る職人たち ～カラリスト篇～」— カラリストの仕事紹介",
        description:
          "映像制作に携わる職種を紹介するシリーズの第1弾で、IMAGICAエンタテインメントメディアサービスのカラリストとして取材を受け、カラリストの役割とやりがいを動画インタビューで語った。",
        links: [
          {
            label: "https://www.dsp.co.jp/tocreator/movie/career-movie/craftspeople_colorist",
            href: "https://www.dsp.co.jp/tocreator/movie/career-movie/craftspeople_colorist",
          },
        ],
      },
      {
        period: "2024年",
        title: "Huluドラマ『十角館の殺人』— インカメラVFXによるルック作り",
        description:
          "実写化不可能と言われた綾辻行人原作のドラマ化作品で、カラリストとして撮影現場に立ち会い、照明部と連携した現場カラコレ／オンセットグレーディング（黒浮き対策・LED 調整など）を担当した。",
        links: [
          {
            label: "VIDEO SALON 記事",
            href: "https://videosalon.jp/report/jukkakukannosatsujin/",
          },
          {
            label: "Imagica EMS 事例紹介",
            href: "https://www.imagica-ems.co.jp/case-study/jukkakukannosatsujin_20240515/",
          },
        ],
      },
      {
        period: "2024年",
        title: "ゲキ×シネ『吉原御免状』— Dolby Cinema 版カラー",
        description:
          "ゲキ×シネ20周年記念の Dolby Cinema 作品で、監督と通常版のカラーをディスカッションし、高コントラストを活かした劇場版のルックを制作した（プロデューサーの製作記で紹介）。",
        links: [
          {
            label: "https://gxcblog.exblog.jp/36845321/",
            href: "https://gxcblog.exblog.jp/36845321/",
          },
        ],
      },
      {
        period: "2023年",
        title: "ゲキ×シネ『薔薇とサムライ2 -海賊女王の帰還-』— Dolby Vision グレーディング",
        description:
          "劇団☆新感線の舞台映像作品で Dolby Vision のカラーグレーディングを担当。LUT を要素分解し、舞台の没入感を高めるルックを構築した（事例記事を執筆）。",
        links: [
          {
            label: "https://www.imagica-ems.co.jp/case-study/barasamu2_231005/",
            href: "https://www.imagica-ems.co.jp/case-study/barasamu2_231005/",
          },
        ],
      },
      {
        period: "2025年",
        title: "NHK 放送100年特集ドラマ『火星の女王』— VFX制作ドキュメント",
        description:
          "「100年後の火星」を描くドラマの VFX／ポストプロダクション工程に参加し、各部署と連携して世界観を映像化した（公式ブログで制作の舞台裏が紹介）。",
        links: [
          {
            label: "https://web.archive.org/web/20251220222008/https://www.nhk.jp/g/ts/54KJPL1QGM/blog/bl/p987Er5pz4/bp/pz9aJoZRyz/",
            href: "https://web.archive.org/web/20251220222008/https://www.nhk.jp/g/ts/54KJPL1QGM/blog/bl/p987Er5pz4/bp/pz9aJoZRyz/",
          },
        ],
      },
    ],
  },
  {
    title: "紹介動画制作",
    items: [
      {
        period: "2023年",
        title: "クラウドワークフロー紹介映像『Next Generation Workflow』— ディレクター",
        description:
          "撮影から仕上げまでを全面クラウド化した新ワークフローの紹介映像で、ディレクターを担当した。",
        links: [
          {
            label: "https://www.imagica-ems.co.jp/case-study/next-generation-workflow-230810/",
            href: "https://www.imagica-ems.co.jp/case-study/next-generation-workflow-230810/",
          },
        ],
      },
    ],
  },
]

/** JST の日付（YYYY-MM-DD）。登壇が開催前かどうかの判定に使う。 */
export function getJstDateKey(now: Date = new Date()) {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

function isUpcomingTalk(item: PressItem, today: string): item is PressItem & { upcoming: UpcomingTalk } {
  return item.upcoming !== undefined && item.upcoming.date >= today
}

/** 登壇記録に出す一覧。開催日を過ぎていない登壇は除く。 */
export function getPressCategories(today: string): PressCategory[] {
  return PRESS_CATEGORIES.map((category) => ({
    ...category,
    items: category.items.filter((item) => !isUpcomingTalk(item, today)),
  }))
}

/** ノート欄で告知する、開催日を過ぎていない登壇。 */
export function getUpcomingTalks(today: string) {
  return PRESS_CATEGORIES.flatMap((category) => category.items.filter((item) => isUpcomingTalk(item, today)))
}
