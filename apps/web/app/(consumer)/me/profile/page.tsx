import { ProfileFormCard } from "@/features/account/components/profile-form";

export default function ProfilePage() {
  return (
    <div className="mx-auto flex max-w-lg flex-col gap-6">
      <h1 className="text-large-title">Profile</h1>
      <ProfileFormCard />
    </div>
  );
}
