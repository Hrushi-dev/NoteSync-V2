import { ArrowRight, Sparkles } from "lucide-react";

interface Props {
  onEnter: () => void;
  loading?: boolean;
  error?: string | null;
}

export function AuthView({ onEnter, loading = false, error = null }: Props) {
  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-[#131316] text-[#ececf1]">
      <div className="w-full max-w-lg text-center space-y-8">
        <div className="mx-auto h-16 w-16 rounded-3xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shadow-2xl shadow-indigo-500/20">
          <Sparkles className="w-8 h-8 text-white" />
        </div>

        <div className="space-y-3">
          <h1 className="text-4xl sm:text-5xl font-semibold tracking-tight text-white">
            Welcome to NoteSync
          </h1>
          <p className="text-sm sm:text-base text-[#989aa6] max-w-md mx-auto">
            Your private AI research and lecture notebook — ready to use.
          </p>
        </div>

        <div className="space-y-3">
          <button
            type="button"
            onClick={onEnter}
            disabled={loading}
            className="inline-flex items-center gap-2.5 rounded-full bg-white hover:bg-neutral-200 disabled:opacity-60 text-[#131316] font-medium text-sm px-7 py-3 transition cursor-pointer shadow-lg"
          >
            {loading ? "Opening…" : "Get started"}
            <ArrowRight className="w-4 h-4" />
          </button>

          {error && (
            <div className="mx-auto max-w-md rounded-xl bg-red-500/10 border border-red-500/30 px-4 py-2.5 text-xs text-red-300">
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
