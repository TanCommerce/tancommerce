import type { FieldInputProps } from "@tanstack/cms-core";
import { useId, useState } from "react";
import {
  digitalDownloadFileSchema,
  digitalDownloadFilesSchema,
  MAX_DIGITAL_DOWNLOAD_FILES,
} from "tancommerce/definition";

const uploadResultSchema = digitalDownloadFileSchema;

export function PrivateDownloadFilesInput({ field, value, onChange, disabled }: FieldInputProps) {
  const inputId = useId();
  const parsedFiles = digitalDownloadFilesSchema.safeParse(value ?? []);
  const files = parsedFiles.success ? parsedFiles.data : [];
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function upload(file: File) {
    if (!parsedFiles.success || files.length >= MAX_DIGITAL_DOWNLOAD_FILES) {
      return;
    }
    setBusy(true);
    setMessage("Uploading private file.");
    try {
      const form = new FormData();
      form.set("file", file);
      const response = await fetch("/api/private-download-files", {
        method: "POST",
        credentials: "same-origin",
        body: form,
      });
      if (!response.ok) {
        throw new Error("The private file was not uploaded.");
      }
      const result = uploadResultSchema.parse(await response.json());
      onChange([...files, result]);
      setMessage("Private file uploaded. Save and publish the product to enable it at checkout.");
    } catch {
      setMessage(
        "Upload failed. Check the CMS upload limit and private media adapter, then retry.",
      );
    } finally {
      setBusy(false);
    }
  }

  function updateFile(index: number, patch: { name?: string }) {
    if (!parsedFiles.success) {
      return;
    }
    onChange(files.map((file, fileIndex) => (fileIndex === index ? { ...file, ...patch } : file)));
  }

  function removeFile(index: number) {
    if (!parsedFiles.success) {
      return;
    }
    onChange(files.filter((_, fileIndex) => fileIndex !== index));
  }

  return (
    <div className="grid gap-3">
      {!parsedFiles.success ? (
        <div className="grid gap-2">
          <p role="alert" className="text-sm text-destructive">
            This saved download list is invalid. Clear it to replace the file list.
          </p>
          <button
            type="button"
            disabled={disabled || busy}
            onClick={() => onChange([])}
            className="min-h-10 w-fit rounded-md border border-input px-3 py-2 text-foreground"
          >
            Clear invalid download list
          </button>
        </div>
      ) : null}
      {files.length > 0 ? (
        <ul className="grid gap-3">
          {files.map((file, index) => (
            <li key={`${file.assetId}-${index}`} className="flex flex-wrap items-end gap-3">
              <label className="grid min-w-52 flex-1 gap-1 text-sm font-medium">
                File name for {file.name}
                <input
                  type="text"
                  value={file.name}
                  maxLength={180}
                  disabled={disabled || busy || !parsedFiles.success}
                  onChange={(event) => updateFile(index, { name: event.currentTarget.value })}
                  className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
                />
              </label>
              <button
                type="button"
                disabled={disabled || busy || !parsedFiles.success}
                aria-label={`Remove ${file.name}`}
                onClick={() => removeFile(index)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <label htmlFor={inputId} className="grid max-w-md gap-1 text-sm font-medium">
        Add a private file
        <input
          id={inputId}
          type="file"
          aria-label="Upload a private file"
          disabled={
            disabled || busy || !parsedFiles.success || files.length >= MAX_DIGITAL_DOWNLOAD_FILES
          }
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) {
              void upload(file);
            }
          }}
          className="min-h-10 rounded-md border border-input bg-background px-3 py-2 text-foreground"
        />
      </label>
      <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
        {message ||
          field.description ||
          "Files use the host CMS media adapter and are delivered only to eligible shoppers."}
      </p>
    </div>
  );
}
