import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ArrowRight, Vote, TrendingUp, ShieldCheck, Smartphone, Users, Lock, CheckCircle2, FileText } from "lucide-react";
import { useState, useEffect } from "react";
import { Logo } from "@/components/ui/logo";
import { Link } from "react-router-dom";
import { Helmet } from "react-helmet-async";
import DaoOfTheWeekBanner from "@/components/DaoOfTheWeekBanner";

function AnimatedBackground({ scrollY }: { scrollY: number }) {
  return (
    <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
      <div
        style={{ transform: `translateY(${(scrollY || 0) * 0.02}px)` }}
        className="absolute -top-24 -left-24 w-[28rem] h-[28rem] bg-gradient-to-br from-[#FF7F3F]/20 via-amber-500/15 to-transparent rounded-full blur-3xl motion-reduce:transform-none"
      />
      <div
        style={{ transform: `translateY(${(scrollY || 0) * -0.015}px)` }}
        className="absolute top-1/4 -right-32 w-[30rem] h-[30rem] bg-gradient-to-br from-amber-500/12 via-orange-600/10 to-transparent rounded-full blur-3xl motion-reduce:transform-none"
      />
      <div className="absolute inset-x-0 top-0 h-[520px] bg-[radial-gradient(ellipse_at_top,rgba(255,127,63,0.14),transparent_70%)]" />
    </div>
  );
}

function SectionHeading({ eyebrow, title, sub }: { eyebrow?: string; title: string; sub?: string }) {
  return (
    <div className="max-w-2xl mx-auto text-center mb-12">
      {eyebrow && (
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-orange-500/10 border border-orange-500/25 text-xs uppercase tracking-widest text-orange-300 font-semibold mb-4">
          {eyebrow}
        </div>
      )}
      <h2 className="text-3xl md:text-4xl font-black text-white tracking-tight mb-3">{title}</h2>
      {sub && <p className="text-slate-300 text-lg">{sub}</p>}
    </div>
  );
}

function WhyWeExistSection() {
  return (
    <section className="py-20 px-6 border-t border-white/10">
      <div className="max-w-3xl mx-auto">
        <div className="text-center mb-4">
          <span className="inline-flex items-center px-3 py-1 rounded-full bg-orange-500/10 border border-orange-500/25 text-xs uppercase tracking-widest text-orange-300 font-semibold">
            Why MtaaDAO
          </span>
        </div>
        <h2 className="text-3xl md:text-4xl font-black text-white tracking-tight mb-6 text-center">
          Shared savings work. Manual money management makes trust harder.
        </h2>
        <div className="text-slate-300 text-lg leading-relaxed space-y-4">
          <p>
            In many groups, one treasurer collects everyone's contributions while balances,
            payment screenshots, and notes are spread across chats and spreadsheets. That can
            make it difficult to confirm what came in, what was approved, and why money moved.
          </p>
          <p>
            MtaaDAO brings contributions and group decisions into a shared treasury with
            records members can review. Your group sets its governance rules; proposal votes
            and any required treasury signer approvals are separate steps.
          </p>
          <p>
            The goal is better infrastructure behind the way communities already save and
            decide together—not a new way of being a community.
          </p>
        </div>
      </div>
    </section>
  );
}

function BuiltForCommunitiesSection() {
  const communities = ["Chamas", "Investment groups", "Savings circles", "Cooperatives", "Community funds"];

  return (
    <section className="py-20 px-6">
      <div className="max-w-5xl mx-auto text-center">
        <SectionHeading
          eyebrow="Built for the way communities already work"
          title="You don't need to change how your community works. You need better infrastructure behind it."
          sub="Bring familiar group savings practices into a more structured, reviewable workflow—and adopt new tools at your own pace."
        />
        <div className="flex flex-wrap justify-center gap-3">
          {communities.map((community) => (
            <span
              key={community}
              className="rounded-full border border-orange-500/25 bg-orange-500/10 px-4 py-2 text-sm font-medium text-orange-100"
            >
              {community}
            </span>
          ))}
        </div>
      </div>
    </section>
  );
}

function WhatYouGetSection() {
  const items = [
    {
      icon: Users,
      title: "Group treasury",
      body: "Create a chama, invite members, and hold contributions in one shared vault instead of one person's account.",
    },
    {
      icon: Smartphone,
      title: "M-Pesa contributions",
      body: "Use familiar mobile-money rails to contribute without needing to start with crypto.",
    },
    {
      icon: Vote,
      title: "Proposals and voting",
      body: "Put payouts, expenses, and investments to a member vote under the rules your group sets.",
    },
    {
      icon: FileText,
      title: "Shared financial records",
      body: "Give members one place to review contribution records, proposal decisions, and treasury activity.",
    },
    {
      icon: CheckCircle2,
      title: "Multisignature approvals",
      body: "Where configured, required treasury signers authorize execution separately from the member vote.",
    },
    {
      icon: Lock,
      title: "Non-custodial architecture",
      body: "Wallet keys are encrypted client-side; control depends on the wallet and treasury settings your group uses.",
    },
  ];

  return (
    <section className="py-20 px-6 bg-slate-900/60 border-y border-white/10">
      <SectionHeading
        eyebrow="Core product"
        title="Everything your group needs to save and decide together"
      />
      <div className="max-w-5xl mx-auto grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {items.map(({ icon: Icon, title, body }) => (
          <Card
            key={title}
            className="bg-slate-900/90 border border-white/10 hover:border-orange-500/40 transition-colors shadow-lg"
          >
            <CardContent className="p-6">
              <div className="w-11 h-11 rounded-xl bg-orange-500/15 border border-orange-500/25 flex items-center justify-center mb-4">
                <Icon className="w-5 h-5 text-orange-400" aria-hidden="true" />
              </div>
              <h3 className="text-white font-bold text-lg mb-2">{title}</h3>
              <p className="text-slate-300 text-sm leading-relaxed">{body}</p>
            </CardContent>
          </Card>
        ))}
      </div>
    </section>
  );
}

function AdvancedFeaturesSection() {
  const items = [
    {
      icon: TrendingUp,
      title: "Markets access with Yuki",
      body: "Explore market data and compare supported exchanges when you're ready. It is an optional expansion, not a requirement for running a chama.",
    },
    {
      icon: ShieldCheck,
      title: "Stablecoin settlement",
      body: "Supported payment flows can connect familiar contributions with digital-asset treasury settlement.",
    },
    {
      icon: CheckCircle2,
      title: "On-chain execution",
      body: "Where enabled for a treasury, approved transactions can be executed and checked on-chain.",
    },
  ];

  return (
    <section className="py-16 px-6 bg-slate-900/60">
      <div className="max-w-6xl mx-auto">
        <SectionHeading
          eyebrow="When you're ready"
          title="More tools—not a requirement"
          sub="Explore digital-asset and market features at your group's pace. The core savings and governance workflow comes first."
        />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {items.map(({ icon: Icon, title, body }) => (
            <Card key={title} className="bg-slate-950/70 border border-white/10">
              <CardContent className="p-6">
                <Icon className="w-5 h-5 text-orange-400 mb-4" aria-hidden="true" />
                <h3 className="text-white font-bold text-lg mb-2">{title}</h3>
                <p className="text-slate-300 text-sm leading-relaxed">{body}</p>
              </CardContent>
            </Card>
          ))}
        </div>
        <div className="mt-8 text-center">
          <Link to="/exchange-markets" className="inline-flex items-center gap-2 text-orange-300 hover:text-orange-200 font-semibold">
            Explore Yuki markets
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
      </div>
    </section>
  );
}

function TransparencySection() {
  return (
    <section className="py-20 px-6 border-y border-white/10">
      <div className="max-w-5xl mx-auto">
        <SectionHeading
          eyebrow="Transparency by design"
          title="Every contribution matters. Every decision leaves a record."
          sub="Members can review treasury activity and proposal decisions. The featured community snapshot below uses public group data—not sample figures."
        />
        <DaoOfTheWeekBanner />
      </div>
    </section>
  );
}

function OriginStorySection() {
  return (
    <section className="py-20 px-6">
      <div className="max-w-3xl mx-auto text-center">
        <SectionHeading
          eyebrow="Our origin"
          title="From Mtaa, for Mtaa."
          sub="In 2015, a youth football fundraiser showed how KSh 50 contributions could add up through collective goodwill—and how scattered money management could make that generosity harder to organize. MtaaDAO grew from that experience: building better infrastructure for communities that already know how to come together."
        />
      </div>
    </section>
  );
}

function HowItWorksSection() {
  const steps = [
    { label: "Create a group", detail: "Set membership, contribution habits, and governance rules." },
    { label: "Contribute", detail: "Members contribute through supported payment methods, including M-Pesa." },
    { label: "Propose", detail: "Submit a payout, expense, or rule change for group consideration." },
    { label: "Vote", detail: "Members vote according to the group's configured governance rules." },
    { label: "Authorize", detail: "If required, configured treasury signers approve the transaction separately." },
    { label: "Execute and record", detail: "The transaction proceeds when its required conditions are met, then activity can be reconciled." },
  ];

  return (
    <section className="py-20 px-6">
      <SectionHeading eyebrow="How it works" title="From group decision to treasury activity" />
      <div className="max-w-5xl mx-auto relative">
        <div
          className="hidden md:block absolute top-5 left-[10%] right-[10%] h-px bg-gradient-to-r from-orange-500/10 via-orange-500/40 to-orange-500/10"
          aria-hidden="true"
        />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-6 relative">
          {steps.map((step, i) => (
            <div key={step.label} className="text-center">
              <div className="w-10 h-10 mx-auto mb-4 rounded-full bg-slate-950 border border-orange-500/50 shadow-[0_0_20px_rgba(255,127,63,0.2)] flex items-center justify-center text-orange-300 font-bold tabular-nums">
                {i + 1}
              </div>
              <div className="text-white font-semibold mb-2">{step.label}</div>
              <div className="text-slate-400 text-sm leading-relaxed">{step.detail}</div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function FAQSection() {
  const faqs = [
    {
      q: "Who can authorize a treasury transaction?",
      a: "A member vote and treasury authorization are separate steps. The group’s governance rules determine whether a proposal passes; configured signer thresholds, contract permissions, and any deployment-specific administrative or emergency controls determine what can execute afterward. Review those settings for your treasury before depositing funds.",
    },
    {
      q: "What if I lose my phone or browser data?",
      a: "Wallet recovery depends on the recovery material available for your wallet. Keep your recovery phrase or exported encrypted keystore and its password somewhere secure and offline. Do not assume browser data is backed up or recoverable; without the required recovery material, access to a self-custody wallet may be permanently lost.",
    },
    {
      q: "What happens if someone posts a fake payment screenshot?",
      a: "A screenshot alone is not proof of a settled contribution. Members should verify contributions against the payment and treasury records available to their group.",
    },
    {
      q: "Do I need to understand crypto or blockchain to use this?",
      a: "No crypto experience is needed to explore the core group workflow. Supported payment methods and on-chain features depend on the product flow and treasury configuration you use.",
    },
    {
      q: "What is the MTAA token for?",
      a: "It's used for governance and for unlocking platform features as your group or account grows. You don't need it to start a basic chama.",
    },
    {
      q: "Is MtaaDAO regulated or insured?",
      a: "MtaaDAO is software for group treasury management and on-chain finance, not a bank. Digital assets are not insured like bank deposits, and this service should not be treated as a substitute for regulated financial services. Review applicable terms and the configuration of your treasury.",
    },
  ];

  return (
    <section className="py-20 px-6 bg-slate-900/60 border-y border-white/10">
      <SectionHeading eyebrow="Before you ask" title="Frequently asked questions" />
      <div className="max-w-3xl mx-auto space-y-6">
        {faqs.map((item) => (
          <div key={item.q} className="border-b border-white/10 pb-6 last:border-b-0">
            <div className="text-white font-semibold text-lg mb-2">{item.q}</div>
            <div className="text-slate-300 leading-relaxed">{item.a}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

export default function MtaaDAOLanding() {
  const [scrollY, setScrollY] = useState(0);

  useEffect(() => {
    const handleScroll = () => setScrollY(window.scrollY || 0);
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  return (
    <>
      <Helmet>
        <title>MtaaDAO - Chama Treasury Management Made Simple | From Mtaa, For Mtaa</title>
        <meta name="theme-color" content="#FF7F3F" />
        <meta name="description" content="MtaaDAO helps chamas and community groups coordinate contributions, proposals, and treasury decisions with reviewable records and optional on-chain tools." />
        <meta property="og:title" content="MtaaDAO - Secure Chama Treasury Management" />
        <meta property="og:description" content="Coordinate group contributions and treasury decisions with reviewable records. Explore optional on-chain tools at your community's pace." />
        <meta property="og:image" content="/mtaa_dao_logos/full_logo_light_banner.png" />
        <meta property="og:url" content="https://mtaadao.com" />
        <meta property="og:type" content="website" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content="MtaaDAO - Chama Treasury Management" />
        <meta name="twitter:description" content="Coordinate group contributions and treasury decisions with reviewable records. From Mtaa, For Mtaa." />
        <meta name="twitter:image" content="/mtaa_dao_logos/full_logo_light_banner.png" />
        <meta name="keywords" content="chama, DAO, treasury management, M-Pesa, blockchain, East Africa, Kenya, group savings" />
        <link rel="canonical" href="https://mtaadao.com" />
      </Helmet>

      <div className="min-h-screen bg-slate-950 text-slate-100 overflow-x-hidden relative flex flex-col">
        <AnimatedBackground scrollY={scrollY} />

        <header className="w-full py-4 px-4 sm:px-6 flex items-center justify-between bg-slate-950/85 backdrop-blur-md border-b border-white/10 z-40 sticky top-0">
          <Link to="/" className="flex items-center space-x-3">
            <Logo variant="icon" size="sm" forceTheme="dark" />
            <span className="font-black text-xl text-white tracking-tight">Mtaa DAO</span>
          </Link>
          <div className="flex items-center gap-2 sm:gap-3">
            <Link to="/login">
              <Button variant="ghost" className="text-slate-200 hover:text-white hover:bg-white/10">
                Log in
              </Button>
            </Link>
            <Link to="/demo" className="hidden sm:inline-flex">
              <Button variant="ghost" className="text-slate-200 hover:text-white hover:bg-white/10">
                Watch demo
              </Button>
            </Link>
            <Link to="/register">
              <Button className="bg-[#FF7F3F] hover:bg-[#E56D2E] text-slate-950 font-semibold shadow-sm">
                Start free
              </Button>
            </Link>
          </div>
        </header>

        <main className="flex-1 relative z-10">
          <section className="relative py-20 sm:py-28 px-6">
            <div className="max-w-6xl mx-auto text-center">
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-orange-500/10 border border-orange-500/25 text-orange-300 text-xs font-semibold uppercase tracking-wider mb-6">
                <span className="w-2 h-2 rounded-full bg-[#FF7F3F] motion-safe:animate-pulse" aria-hidden="true" />
                From Mtaa, For Mtaa
              </div>

              <h1 className="text-4xl sm:text-5xl md:text-6xl font-black text-white tracking-tight mb-6 leading-[1.08] max-w-4xl mx-auto">
                Chama money shouldn't depend on{" "}
                <span className="bg-gradient-to-r from-[#FF7F3F] via-amber-400 to-orange-300 bg-clip-text text-transparent">
                  one person's honesty.
                </span>
              </h1>

              <p className="text-lg sm:text-xl text-slate-300 max-w-2xl mx-auto mb-10 leading-relaxed">
                MtaaDAO helps your group manage contributions and treasury decisions together.
                Use familiar payment methods, review group activity, and explore on-chain tools
                when your community is ready.
              </p>

              <div className="flex flex-col sm:flex-row justify-center items-center gap-4 mb-5">
                <Link to="/register" className="w-full sm:w-auto">
                  <Button
                    size="lg"
                    className="w-full sm:w-auto px-8 bg-[#FF7F3F] hover:bg-[#E56D2E] text-slate-950 font-bold shadow-[0_10px_30px_rgba(255,127,63,0.28)]"
                  >
                    Create your group
                  </Button>
                </Link>
                <Link to="/demo" className="w-full sm:w-auto">
                  <Button
                    size="lg"
                    variant="outline"
                    className="w-full sm:w-auto px-8 border-white/20 bg-white/5 text-white hover:bg-white/10 hover:border-orange-400/50"
                  >
                    Watch the demo
                  </Button>
                </Link>
              </div>
              <p className="text-sm text-slate-400">No crypto experience needed to get started.</p>

              {/* Architecture trust strip (grounded in real platform mechanics) */}
              <div className="max-w-4xl mx-auto mt-14 grid grid-cols-1 sm:grid-cols-3 gap-4 text-left">
                <div className="rounded-xl border border-white/10 bg-slate-900/70 p-4 flex items-start gap-3">
                  <Smartphone className="w-5 h-5 text-orange-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-semibold text-white">Contributions, together</div>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Keep contribution and treasury activity reviewable by your group.
                    </p>
                  </div>
                </div>
                <div className="rounded-xl border border-white/10 bg-slate-900/70 p-4 flex items-start gap-3">
                  <CheckCircle2 className="w-5 h-5 text-emerald-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-semibold text-white">Votes and signers</div>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Member approval and any required treasury signer authorization are distinct.
                    </p>
                  </div>
                </div>
                <div className="rounded-xl border border-white/10 bg-slate-900/70 p-4 flex items-start gap-3">
                  <Lock className="w-5 h-5 text-amber-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <div className="text-sm font-semibold text-white">Wallet recovery</div>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Secure your wallet's recovery phrase or encrypted keystore and password.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <WhyWeExistSection />
          <BuiltForCommunitiesSection />
          <WhatYouGetSection />
          <HowItWorksSection />
          <TransparencySection />
          <OriginStorySection />
          <AdvancedFeaturesSection />
          <FAQSection />

          <section className="py-20 px-6 relative overflow-hidden">
            <div
              className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(255,127,63,0.12),transparent_65%)] pointer-events-none"
              aria-hidden="true"
            />
            <div className="max-w-3xl mx-auto text-center relative">
              <h2 className="text-3xl sm:text-4xl font-black text-white tracking-tight mb-4">
                Your group's money, your group's rules.
              </h2>
              <p className="text-slate-300 mb-8 text-lg">
                Set up a treasury your members can see and vote on — today.
              </p>
              <Link to="/register">
                <Button
                  size="lg"
                  className="px-10 bg-[#FF7F3F] hover:bg-[#E56D2E] text-slate-950 font-bold shadow-[0_10px_30px_rgba(255,127,63,0.28)]"
                >
                  Create your group
                  <ArrowRight className="w-4 h-4 ml-2" />
                </Button>
              </Link>
            </div>
          </section>
        </main>

        <footer className="w-full py-10 px-6 bg-slate-950 border-t border-white/10 text-slate-300 relative z-10">
          <div className="max-w-6xl mx-auto">
            <div className="flex flex-col md:flex-row items-center justify-between gap-4 mb-5">
              <div className="flex items-center gap-2">
                <Logo variant="icon" size="sm" forceTheme="dark" />
                <span className="font-bold text-white">© 2026 Mtaa DAO</span>
              </div>
              <nav className="flex flex-wrap gap-6 text-sm justify-center md:justify-end" aria-label="Footer navigation">
                <Link to="/success-stories" className="hover:text-orange-300 transition-colors">Success Stories</Link>
                <Link to="/pricing" className="hover:text-orange-300 transition-colors">Pricing</Link>
                <a href="/whitepaper.html" target="_blank" rel="noopener noreferrer" className="hover:text-orange-300 transition-colors">
                  Whitepaper
                </a>
                <Link to="/blog" className="hover:text-orange-300 transition-colors">Blog</Link>
                <Link to="/terms" className="hover:text-orange-300 transition-colors">Terms</Link>
                <Link to="/privacy" className="hover:text-orange-300 transition-colors">Privacy</Link>
              </nav>
            </div>
            <p className="text-xs text-slate-400 text-center md:text-left leading-relaxed">
              MtaaDAO is a non-custodial technology platform for group treasury management and on-chain finance.
              It is not a bank and is not FDIC-insured or equivalent. Please review the whitepaper
              and terms before contributing funds.
            </p>
          </div>
        </footer>
      </div>
    </>
  );
}
