import { ProviderPage } from "@/features/directory/components/provider-page";

export default async function ProviderRoute({ params }: PageProps<"/providers/[slug]">) {
  const { slug } = await params;
  return <ProviderPage slug={slug} />;
}
