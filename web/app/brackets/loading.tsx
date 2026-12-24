import { PageHeader } from "@/components/ui";

/** The plan takes a few seconds the first time: it plays the tournament thousands of times. */
export default function Loading() {
  return (
    <>
      <PageHeader title="Brackets" subtitle="Built to win the pool, not just to be right" />
      <p className="text-[13px] text-slate-500">Playing out the tournament a few thousand times…</p>
    </>
  );
}
