import { DirectoryList } from "@/features/directory/components/directory-list";

export default function ProvidersPage() {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-large-title">Providers</h1>
        <p className="mt-1 text-lg text-muted-foreground">Find a provider and book a time.</p>
      </div>
      <DirectoryList />
    </div>
  );
}
