import { createElement, type ComponentProps } from "react";
import { cn } from "cn";

export const uiTypeset = "typeset typeset-ui";

const variants = {
  body: "text-sm",
  muted: "text-sm text-muted-foreground",
  caption: "text-xs text-muted-foreground",
  label: "text-sm font-medium",
  section: "text-section font-medium",
  display: "text-display font-medium wrap-anywhere",
};

type TextTag =
  | "h1"
  | "h2"
  | "h3"
  | "h4"
  | "h5"
  | "h6"
  | "p"
  | "span"
  | "small"
  | "strong"
  | "em"
  | "code"
  | "blockquote"
  | "pre"
  | "dt"
  | "dd"
  | "div";

// A single UI text run keeps its parent's rhythm unless a role sets the size.
// Long-form renderers use one .typeset container for the entire document.
export function Typeset<T extends TextTag = "p">({
  as,
  variant,
  className,
  ...props
}: ComponentProps<T> & { as?: T; variant?: keyof typeof variants }) {
  return createElement(as ?? "p", {
    ...props,
    className: cn(uiTypeset, variant && variants[variant], className),
  });
}
