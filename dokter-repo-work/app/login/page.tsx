import { redirect } from "next/navigation";

// Backwards-compatible route: the product no longer has an email/password login page.
export default function LoginPage() {
  redirect("/dashboard");
}
