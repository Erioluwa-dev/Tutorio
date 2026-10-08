import Link from "next/link";

export default function Home() {
  return (
    <>
      <h1>Tutorio</h1>
      <p>Don&apos;t just get an explanation. Get to the point where you can actually do it.</p>
      <nav className="links" aria-label="Account">
        <Link href="/sign-up">Create an account</Link>
        <Link href="/sign-in">Sign in</Link>
      </nav>
    </>
  );
}
