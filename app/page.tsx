'use client';

import { useState, useTransition, useEffect, useRef } from 'react';
import { searchTools, refineSearch, getQueryUnderstanding, Tool, getCategories, getTools } from '@/app/actions/search';
import { getBrowserEmbedding } from '@/utils/embedding';
import { Input } from '@/components/ui/input';
import { ToolCard } from '@/components/ToolCard';
import { Sparkles, Loader2, X, Search, Wand2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export default function Home() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Tool[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [isPending, startTransition] = useTransition();
  const [isSearching, setIsSearching] = useState(false);
  const [isRefining, setIsRefining] = useState(false);
  const [refined, setRefined] = useState(false);
  const runIdRef = useRef(0);

  // Initial Load
  useEffect(() => {
    async function init() {
      try {
        console.log('Initializing... calling server actions');
        const [cats, tools] = await Promise.all([
          getCategories(),
          getTools('All')
        ]);
        console.log('Received:', { cats, tools });
        setCategories(['All', ...cats]);
        setResults(tools);
      } catch (e) {
        console.error('Init error:', e);
      }
    }
    init();
  }, []);

  const handleSearch = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;

    if (!query.trim()) {
      loadCategory('All');
      return;
    }

    const currentRun = ++runIdRef.current;
    const q = query.trim();
    setIsSearching(true);
    setIsRefining(false);
    setRefined(false);

    startTransition(async () => {
      // Phase 1 (fast): embed in the browser, then hybrid-search immediately
      let embedding: number[] = [];
      try {
        embedding = await getBrowserEmbedding(q);
      } catch (eb) {
        console.error('Browser embedding failed:', eb);
      }

      let instant: Tool[] = [];
      if (embedding.length > 0) {
        try {
          instant = await searchTools(q, embedding);
        } catch (es) {
          console.error('Hybrid search failed:', es);
        }
      }
      if (runIdRef.current !== currentRun) return;
      if (instant.length > 0) {
        setResults(instant);
        setIsSearching(false);
      }

      // Phase 2 (progressive): LLM understands + reranks
      setIsRefining(true);
      try {
        // Server expands the query (Cerebras); we embed the expanded text here
        // in the browser so the server never loads an embedding model.
        const expandedQuery = await getQueryUnderstanding(q);
        let expandedEmbedding: number[] = [];
        try {
          expandedEmbedding = await getBrowserEmbedding(expandedQuery);
        } catch (eb2) {
          console.error('Browser embedding (expanded) failed:', eb2);
        }
        let refinedTools: Tool[] = [];
        if (expandedEmbedding.length > 0) {
          refinedTools = await refineSearch(q, expandedEmbedding, expandedQuery);
        }
        if (runIdRef.current !== currentRun) return;
        if (refinedTools.length > 0) {
          setResults(refinedTools);
          setRefined(true);
        }
      } catch (er) {
        console.error('Refine failed:', er);
      } finally {
        if (runIdRef.current === currentRun) {
          setIsRefining(false);
          setIsSearching(false);
        }
      }
    });
  };

  const loadCategory = async (cat: string) => {
    setSelectedCategory(cat);
    setQuery('');
    runIdRef.current += 1;
    setIsSearching(false);
    setIsRefining(false);
    setRefined(false);

    const tools = await getTools(cat);
    setResults(tools);
  };

  const clearSearch = () => {
    setQuery('');
    runIdRef.current += 1;
    setIsSearching(false);
    setIsRefining(false);
    setRefined(false);
    loadCategory('All');
  };

  return (
    <main className="min-h-screen bg-neutral-50 selection:bg-indigo-100 selection:text-indigo-900 pb-20">
      {/* Background Gradients */}
      <div className="fixed inset-0 -z-10 h-full w-full bg-neutral-50">
        <div className="absolute top-0 z-[-2] h-screen w-screen bg-[radial-gradient(100%_50%_at_50%_0%,rgba(99,102,241,0.13)_0,rgba(0,163,255,0)_50%,rgba(0,163,255,0)_100%)]"></div>
      </div>

      <div className="container mx-auto px-4 py-8 max-w-7xl">
        {/* Header & Search - Full Width */}
        <div className="text-center space-y-6 mb-12">
          <div className="inline-flex items-center rounded-full border border-indigo-200 bg-white/50 px-3 py-1 text-sm text-indigo-800 backdrop-blur-md">
            <Sparkles className="mr-2 h-3 w-3" />
            AI-Powered Discovery
          </div>
          <h1 className="text-4xl font-extrabold tracking-tight text-gray-900 sm:text-5xl">
            Tool Pulse: <span className="text-transparent bg-clip-text bg-gradient-to-r from-indigo-600 to-violet-500">Find the perfect tool</span>
          </h1>

          <div className="max-w-2xl mx-auto relative mt-8">
            <Input
              startIcon={<Search className="h-4 w-4" />}
              placeholder="Describe what you want to achieve..."
              className="h-14 text-lg shadow-xl border-indigo-100 bg-white focus-visible:ring-indigo-500 rounded-2xl pl-12"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleSearch}
              disabled={isPending}
            />
            {query && (
              <button onClick={clearSearch} className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600">
                <X className="h-5 w-5" />
              </button>
            )}
            {isPending && (
              <div className="absolute right-12 top-1/2 -translate-y-1/2">
                <Loader2 className="h-5 w-5 animate-spin text-indigo-500" />
              </div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          {/* Sidebar - Categories */}
          <aside className="lg:col-span-3 space-y-4">
            <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5 sticky top-8 max-h-[80vh] overflow-hidden flex flex-col">
              <h3 className="font-semibold text-gray-900 mb-4 px-2">Categories</h3>
              <div className="flex flex-col space-y-1 overflow-y-auto pr-2 custom-scrollbar flex-1">
                {categories.map((cat) => (
                  <button
                    key={cat}
                    onClick={() => loadCategory(cat)}
                    className={cn(
                      "text-left px-3 py-2 rounded-lg text-sm font-medium transition-colors truncate w-full",
                      selectedCategory === cat
                        ? "bg-indigo-50 text-indigo-700"
                        : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"
                    )}
                    title={cat}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              <div className="pt-4 mt-2 border-t border-gray-100">
                <a
                  href="/submit"
                  className="flex items-center justify-center w-full px-4 py-2 text-sm font-medium text-indigo-600 bg-indigo-50 rounded-xl hover:bg-indigo-100 transition-colors"
                >
                  <Sparkles className="mr-2 h-4 w-4" />
                  Submit a Tool
                </a>
              </div>
            </div>
          </aside>

          {/* Main Content - Results */}
          <section className="lg:col-span-9">
            <div className="animate-in fade-in slide-in-from-bottom-4 duration-700">
              <div className="flex items-center justify-between mb-6 px-2">
                <h2 className="text-xl font-bold text-gray-900">
                  {isSearching || isRefining ? (
                    <span className="inline-flex items-center gap-2">
                      {refined ? 'Results (AI Refined)' : 'Search Results'}
                      {(isRefining || isSearching) && <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />}
                    </span>
                  ) : (
                    selectedCategory === 'All' ? 'All Tools' : selectedCategory
                  )}
                </h2>
                <span className="text-sm text-gray-500 bg-white px-3 py-1 rounded-full border border-gray-200">
                  {results.length} tools
                </span>
              </div>

              {isRefining && (
                <div className="mb-5 flex items-center gap-2 rounded-xl border border-indigo-100 bg-indigo-50/60 px-4 py-3 text-sm text-indigo-800">
                  <Wand2 className="h-4 w-4 shrink-0" />
                  Refining results with AI so the best matches surface first...
                </div>
              )}

              {results.length === 0 ? (
                <div className="text-center py-20 bg-white rounded-3xl border border-dashed border-gray-200">
                  <p className="text-gray-500">No tools found. Try searching for something else!</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                  {results.map((tool) => (
                    <ToolCard key={tool.id} tool={tool} />
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}