// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { PrivateDownloadFilesInput } from "../src/private-download-files-input.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("uploads a private file and adds its opaque CMS media key to the product field", async () => {
  const onChange = vi.fn();
  const fetchMock = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ assetId: "download-0123456789abcdef0123456789abcdef", name: "Guide.pdf" }),
        {
          status: 201,
          headers: { "content-type": "application/json" },
        },
      ),
  );
  vi.stubGlobal("fetch", fetchMock);

  render(
    <PrivateDownloadFilesInput
      field={{ name: "downloadFiles", label: "Download files", type: "json" }}
      value={[]}
      onChange={onChange}
      changed={false}
    />,
  );

  fireEvent.change(screen.getByLabelText("Upload a private file"), {
    target: { files: [new File(["guide"], "Guide.pdf", { type: "application/pdf" })] },
  });

  await waitFor(() => {
    expect(onChange).toHaveBeenCalledWith([
      { assetId: "download-0123456789abcdef0123456789abcdef", name: "Guide.pdf" },
    ]);
  });
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/private-download-files",
    expect.objectContaining({ method: "POST", credentials: "same-origin" }),
  );
  expect(
    await screen.findByText(
      "Private file uploaded. Save and publish the product to enable it at checkout.",
    ),
  ).toBeTruthy();
});

it("renders existing file names and lets staff rename or detach a file from the draft", () => {
  const onChange = vi.fn();
  const props = {
    field: { name: "downloadFiles", label: "Download files", type: "json" as const },
    onChange,
    changed: false,
  };
  const { rerender } = render(
    <PrivateDownloadFilesInput
      {...props}
      value={[{ assetId: "download-0123456789abcdef0123456789abcdef", name: "Guide.pdf" }]}
    />,
  );

  fireEvent.change(screen.getByLabelText("File name for Guide.pdf"), {
    target: { value: "Quick start guide.pdf" },
  });
  expect(onChange).toHaveBeenLastCalledWith([
    { assetId: "download-0123456789abcdef0123456789abcdef", name: "Quick start guide.pdf" },
  ]);
  rerender(
    <PrivateDownloadFilesInput
      {...props}
      value={[
        { assetId: "download-0123456789abcdef0123456789abcdef", name: "Quick start guide.pdf" },
      ]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove Quick start guide.pdf" }));
  expect(onChange).toHaveBeenLastCalledWith([]);
});

it("requires an explicit draft change before replacing a malformed saved list", () => {
  const onChange = vi.fn();
  render(
    <PrivateDownloadFilesInput
      field={{ name: "downloadFiles", label: "Download files", type: "json" }}
      value={[{ assetId: "https://public.example.test/file.pdf", name: "Invalid.pdf" }]}
      onChange={onChange}
      changed={false}
    />,
  );

  expect(screen.getByRole("alert").textContent).toContain(
    "This saved download list is invalid. Clear it to replace the file list.",
  );
  expect(screen.getByLabelText("Upload a private file")).toHaveProperty("disabled", true);
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Clear invalid download list" }));
  expect(onChange).toHaveBeenCalledWith([]);
});
