import { describe, it, expect, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import NbiAreaMappings from "../../client/src/components/NbiAreaMappings";

/** The Areas card rendered once, with a venue connected and nothing cleared. */
vi.mock("@/lib/trpc", () => {
  const data = {
    connectionKey: "uat:1001", spaces: [{ id: 1, name: "Restaurant", maxCapacity: 40 }], mappings: [], sections: [], services: [],
    catalogFetchedAt: null, defaultBufferMinutes: 30, inactiveMappedSpaces: 0,
  };
  const mutation = () => ({ mutate() {}, isPending: false, isSuccess: false });
  return {
    trpc: {
      useUtils: () => ({}),
      nbi: {
        listAreas: { useQuery: () => ({ data, isLoading: false, isError: false }) },
        refreshAreas: { useMutation: mutation },
        saveMappings: { useMutation: mutation },
      },
    },
  };
});

describe("Areas card: the note that unsaved changes were cleared", () => {
  it("is an empty status on the page before there is anything to say, so screen readers announce it when it fills", () => {
    const html = renderToStaticMarkup(createElement(NbiAreaMappings, { keySaved: true }));
    expect(html).toContain('<p role="status" class="sr-only"></p>');
    expect(html).not.toMatch(/so they were cleared/);
  });
});
