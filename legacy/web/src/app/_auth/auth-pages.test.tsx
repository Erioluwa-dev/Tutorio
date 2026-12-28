import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AI_SIGNUP_TEXT } from "@tutorio/core";

// The pages read the router only after a submit; rendering needs a stand-in outside the Next app router.
// Bun's module mocks apply to the whole run, so everything else in next/navigation stays real.
const navigation = await import("next/navigation");
void mock.module("next/navigation", () => ({ ...navigation, useRouter: () => ({ push: () => undefined }) }));

const { default: SignUpPage } = await import("../sign-up/page");
const { default: SignInPage } = await import("../sign-in/page");

describe("sign-up page", () => {
  test("keeps the E-014 AI sentence above the submit button", () => {
    const html = renderToStaticMarkup(<SignUpPage />);
    expect(html).toContain(`<p class="auth-notice">${AI_SIGNUP_TEXT}</p>`);
    expect(html.indexOf(AI_SIGNUP_TEXT)).toBeLessThan(html.indexOf("Create account"));
  });

  test("submits with a primary button and offers sign-in as a button, not a text link", () => {
    const html = renderToStaticMarkup(<SignUpPage />);
    expect(html).toMatch(/<button type="submit" class="btn btn-primary">Create account<\/button>/);
    expect(html).toMatch(/<a class="btn btn-secondary" href="\/sign-in">I already have an account<\/a>/);
  });

  test("keeps the labelled fields and the 8-character password rule", () => {
    const html = renderToStaticMarkup(<SignUpPage />);
    for (const id of ["name", "email", "password"]) expect(html).toContain(`for="${id}"`);
    expect(html).toContain('minLength="8"');
  });

  test("marks Sign up as the current page in the switch, with a labelled back button", () => {
    const html = renderToStaticMarkup(<SignUpPage />);
    expect(html).toMatch(/<a aria-current="page" href="\/sign-up">Sign up<\/a>/);
    expect(html).toContain('class="icon-btn" aria-label="Back to the home page"');
  });
});

describe("sign-in page", () => {
  test("submits with a primary button and offers sign-up as a button", () => {
    const html = renderToStaticMarkup(<SignInPage />);
    expect(html).toMatch(/<button type="submit" class="btn btn-primary">Sign in<\/button>/);
    expect(html).toMatch(/<a class="btn btn-secondary" href="\/sign-up">Create an account<\/a>/);
    expect(html).toMatch(/<a aria-current="page" href="\/sign-in">Sign in<\/a>/);
  });
});
