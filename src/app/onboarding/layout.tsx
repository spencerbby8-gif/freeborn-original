import { RestrictedRedirect } from "@/components/restricted-redirect";

export default function OnboardingLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <RestrictedRedirect />
      {children}
    </>
  );
}
