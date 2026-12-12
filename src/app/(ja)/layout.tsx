import SiteLayout from "@/lib/i18n/site-layout";

export { metadata } from "@/lib/i18n/site-layout";

const RootLayout: (props: { children: React.ReactNode }) => ReturnType<typeof SiteLayout> = SiteLayout;
export default RootLayout;
