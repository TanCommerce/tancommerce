import { createElement, useEffect, useId, useRef, useState } from "react";
import type { ComponentType, KeyboardEvent, MouseEvent } from "react";
import type { FieldInputProps } from "@tanstack/cms-core";

export interface TaxClassOption {
  name: string;
  slug: string;
}

export interface TaxClassOptionPage {
  items: Array<TaxClassOption>;
  nextOffset: number;
  total: number;
}

export interface TaxClassOptionQuery {
  limit: number;
  offset: number;
  search: string;
}

export type TaxClassOptionLoader = (query: TaxClassOptionQuery) => Promise<TaxClassOptionPage>;

const TAX_CLASS_PAGE_SIZE = 20;

function keepFocus(event: MouseEvent<HTMLElement>) {
  event.preventDefault();
}

/**
 * Bind the CMS host's authorized tax-class query to the product editor input.
 * The stored value remains the canonical class slug used by checkout.
 */
export function createTaxClassInput(
  loadOptions: TaxClassOptionLoader,
): ComponentType<FieldInputProps> {
  function TaxClassInput({ field, value, onChange, disabled }: FieldInputProps) {
    const slug = typeof value === "string" ? value : "";
    const listId = useId();
    const [selectedSlug, setSelectedSlug] = useState(slug);
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [options, setOptions] = useState<Array<TaxClassOption>>([]);
    const [nextOffset, setNextOffset] = useState(0);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(false);
    const [selectedName, setSelectedName] = useState("");
    const [selectedNameSlug, setSelectedNameSlug] = useState("");
    const [selectedNameError, setSelectedNameError] = useState(false);
    const [active, setActive] = useState(0);
    const request = useRef(0);

    useEffect(() => {
      setSelectedSlug(slug);
    }, [slug]);

    useEffect(() => {
      let current = true;
      if (!selectedSlug) {
        setSelectedName("");
        setSelectedNameSlug("");
        setSelectedNameError(false);
        return () => {
          current = false;
        };
      }

      setSelectedNameError(false);
      void loadOptions({ limit: TAX_CLASS_PAGE_SIZE, offset: 0, search: selectedSlug })
        .then((page) => {
          if (!current) {
            return;
          }
          const selected = page.items.find((item) => item.slug === selectedSlug);
          setSelectedName(selected?.name ?? "");
          setSelectedNameSlug(selected ? selectedSlug : "");
        })
        .catch(() => {
          if (current) {
            setSelectedName("");
            setSelectedNameSlug("");
            setSelectedNameError(true);
          }
        });

      return () => {
        current = false;
      };
    }, [selectedSlug]);

    useEffect(() => {
      if (!open) {
        return;
      }
      const currentRequest = ++request.current;
      setLoading(true);
      setError(false);
      setOptions([]);
      setNextOffset(0);
      setTotal(0);
      void loadOptions({ limit: TAX_CLASS_PAGE_SIZE, offset: 0, search: query.trim() })
        .then((page) => {
          if (request.current !== currentRequest) {
            return;
          }
          setOptions(page.items);
          setNextOffset(page.nextOffset);
          setTotal(page.total);
          setActive(0);
        })
        .catch(() => {
          if (request.current === currentRequest) {
            setOptions([]);
            setTotal(0);
            setError(true);
          }
        })
        .finally(() => {
          if (request.current === currentRequest) {
            setLoading(false);
          }
        });
      return () => {
        request.current += 1;
      };
    }, [open, query]);

    const choose = (option: TaxClassOption) => {
      setSelectedSlug(option.slug);
      setSelectedName(option.name);
      setSelectedNameSlug(option.slug);
      setSelectedNameError(false);
      onChange(option.slug);
      setOpen(false);
      setQuery("");
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActive((index) => Math.min(index + 1, options.length));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setActive((index) => Math.max(index - 1, 0));
      } else if (event.key === "Enter" && active === 0) {
        event.preventDefault();
        setSelectedSlug("");
        setSelectedName("");
        setSelectedNameSlug("");
        onChange("");
        setOpen(false);
        setQuery("");
      } else if (event.key === "Enter" && options[active - 1]) {
        event.preventDefault();
        choose(options[active - 1]);
      } else if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        setQuery("");
      }
    };

    const currentLabel = selectedSlug
      ? selectedNameSlug === selectedSlug && selectedName
        ? `${selectedName} (${selectedSlug})`
        : `Saved tax class (${selectedSlug})`
      : "Standard class";
    const controlStyle = {
      backgroundColor: "var(--cms-admin-surface)",
      border: "1px solid var(--cms-admin-border)",
      borderRadius: "0.375rem",
      color: "var(--cms-admin-fg)",
      padding: "0.5rem 0.75rem",
    };

    return createElement(
      "div",
      {
        role: "group",
        "aria-label": field.label,
        style: { color: "var(--cms-admin-fg)", display: "grid", gap: "0.5rem" },
      },
      !open
        ? createElement(
            "div",
            { style: { alignItems: "center", display: "flex", gap: "0.5rem" } },
            createElement("span", { "data-testid": "tax-class-current" }, currentLabel),
            createElement(
              "button",
              {
                type: "button",
                disabled,
                style: controlStyle,
                onClick: () => {
                  setQuery("");
                  setOpen(true);
                },
                "aria-label": `Choose ${field.label}`,
              },
              "Choose",
            ),
          )
        : createElement(
            "div",
            { style: { display: "grid", gap: "0.5rem" } },
            createElement(
              "p",
              { "data-testid": "tax-class-current" },
              `Current selection: ${currentLabel}`,
            ),
            createElement("input", {
              autoFocus: true,
              type: "search",
              role: "combobox",
              "aria-label": `${field.label} search`,
              "aria-autocomplete": "list",
              "aria-expanded": true,
              "aria-controls": listId,
              "aria-activedescendant":
                active === 0
                  ? `${listId}-standard`
                  : options[active - 1]
                    ? `${listId}-${options[active - 1].slug}`
                    : undefined,
              value: query,
              disabled,
              style: { ...controlStyle, width: "100%" },
              onChange: (event) => {
                const target: unknown = event.currentTarget;
                if (
                  typeof target === "object" &&
                  target !== null &&
                  "value" in target &&
                  typeof target.value === "string"
                ) {
                  setQuery(target.value);
                }
              },
              onKeyDown: handleKeyDown,
            }),
            createElement(
              "div",
              {
                id: listId,
                role: "listbox",
                "aria-label": "Configured tax classes",
                style: {
                  backgroundColor: "var(--cms-admin-surface)",
                  border: "1px solid var(--cms-admin-border)",
                  borderRadius: "0.375rem",
                  maxHeight: "15rem",
                  overflowY: "auto",
                  padding: "0.25rem",
                },
              },
              createElement(
                "div",
                {
                  id: `${listId}-standard`,
                  role: "option",
                  tabIndex: -1,
                  "aria-selected": selectedSlug === "",
                  "aria-disabled": disabled,
                  onMouseDown: keepFocus,
                  onMouseEnter: () => setActive(0),
                  onClick: () => {
                    if (disabled) {
                      return;
                    }
                    setSelectedSlug("");
                    setSelectedName("");
                    setSelectedNameSlug("");
                    setSelectedNameError(false);
                    onChange("");
                    setOpen(false);
                    setQuery("");
                  },
                  style: {
                    backgroundColor: active === 0 ? "var(--cms-admin-hover)" : "transparent",
                    borderRadius: "0.25rem",
                    color: "var(--cms-admin-fg)",
                    cursor: "pointer",
                    padding: "0.5rem 0.75rem",
                  },
                },
                "Standard class",
              ),
              ...options.map((option, index) =>
                createElement(
                  "div",
                  {
                    key: option.slug,
                    id: `${listId}-${option.slug}`,
                    role: "option",
                    tabIndex: -1,
                    "aria-selected": option.slug === selectedSlug,
                    "aria-disabled": disabled,
                    onMouseDown: keepFocus,
                    onMouseEnter: () => setActive(index + 1),
                    onClick: () => {
                      if (!disabled) {
                        choose(option);
                      }
                    },
                    style: {
                      backgroundColor:
                        index + 1 === active ? "var(--cms-admin-hover)" : "transparent",
                      borderRadius: "0.25rem",
                      color: "var(--cms-admin-fg)",
                      cursor: "pointer",
                      padding: "0.5rem 0.75rem",
                    },
                  },
                  `${option.name} (${option.slug})`,
                ),
              ),
            ),
            loading ? createElement("p", { role: "status" }, "Loading tax classes…") : null,
            error
              ? createElement(
                  "p",
                  { role: "alert" },
                  "Tax classes could not be loaded. Try again or keep the current value.",
                )
              : null,
            !loading && !error && options.length === 0
              ? createElement("p", null, "No configured tax classes match this search.")
              : null,
            nextOffset < total
              ? createElement(
                  "button",
                  {
                    type: "button",
                    disabled: loading,
                    style: controlStyle,
                    onMouseDown: keepFocus,
                    onClick: () => {
                      const currentRequest = ++request.current;
                      setLoading(true);
                      setError(false);
                      void loadOptions({
                        limit: TAX_CLASS_PAGE_SIZE,
                        offset: nextOffset,
                        search: query.trim(),
                      })
                        .then((page) => {
                          if (request.current !== currentRequest) {
                            return;
                          }
                          setOptions((current) => [...current, ...page.items]);
                          setNextOffset(page.nextOffset);
                          setTotal(page.total);
                        })
                        .catch(() => {
                          if (request.current === currentRequest) {
                            setError(true);
                          }
                        })
                        .finally(() => {
                          if (request.current === currentRequest) {
                            setLoading(false);
                          }
                        });
                    },
                  },
                  "Load more tax classes",
                )
              : null,
            createElement(
              "button",
              {
                type: "button",
                disabled,
                style: controlStyle,
                onMouseDown: keepFocus,
                onClick: () => {
                  setOpen(false);
                  setQuery("");
                },
              },
              "Cancel",
            ),
          ),
      selectedNameError
        ? createElement("p", { role: "status" }, "Could not load the saved tax class name.")
        : null,
    );
  }

  return TaxClassInput;
}
