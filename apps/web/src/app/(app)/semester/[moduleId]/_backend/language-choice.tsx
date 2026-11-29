"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { chooseModuleLanguageAction } from "./actions";

export function LanguageChoice({ moduleId, selected }: { moduleId: string; selected: "python" | "c" | null }) {
  const router = useRouter();
  const [language, setLanguage] = useState<"python" | "c">(selected ?? "python");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(): Promise<void> {
    setBusy(true);
    setMessage(null);
    try {
      const result = await chooseModuleLanguageAction(moduleId, language);
      if (!result.ok) setMessage(result.message);
      else router.refresh();
    } catch {
      setMessage("We couldn't save your language. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-labelledby="language-choice-heading">
      <h3 id="language-choice-heading">Programming language</h3>
      <p>Choose the language you want to use for code questions. Algorithm traces work in either language. A change applies to newly selected questions.</p>
      <label>
        Your language{" "}
        <select value={language} onChange={(event) => { setLanguage(event.currentTarget.value as "python" | "c"); }}>
          <option value="python">Python</option>
          <option value="c">C</option>
        </select>
      </label>{" "}
      <button type="button" className="btn btn-secondary" disabled={busy || language === selected} onClick={() => { void save(); }}>
        {busy ? "Saving..." : selected === null ? "Choose language" : "Change language"}
      </button>
      {message !== null && <p role="alert">{message}</p>}
      {selected === null && <p role="status">Choose a language before starting this course.</p>}
    </section>
  );
}
