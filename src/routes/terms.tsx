import { createFileRoute } from "@tanstack/react-router";
import { InfoPage } from "@/components/site/InfoPage";

export const Route = createFileRoute("/terms")({
  head: () => ({
    meta: [
      { title: "Terms of Use — TEXITcoin Wallet" },
      {
        name: "description",
        content:
          "Plain-English terms for the TEXITcoin browser wallet: non-custodial keys, beta software, network fees, and what you are responsible for.",
      },
      { property: "og:title", content: "Terms of Use — TEXITcoin Wallet" },
      {
        property: "og:description",
        content:
          "Plain-English terms for the TEXITcoin browser wallet: non-custodial keys, beta software, network fees, and what you are responsible for.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "twitter:title", content: "Terms of Use — TEXITcoin Wallet" },
      {
        name: "twitter:description",
        content:
          "Plain-English terms for the TEXITcoin browser wallet: non-custodial keys, beta software, network fees, and what you are responsible for.",
      },
    ],
  }),
  component: Terms,
});

function Terms() {
  return (
    <InfoPage title="Terms of Use" updated="October 25, 2026">
      <p>
        These terms explain what the TEXITcoin Wallet does and does not do, in plain English. By
        opening the wallet you agree to them.
      </p>

      <h2>What this wallet is</h2>
      <p>
        A free tool that runs in your browser (or as an app installed from it) for holding and
        moving TEXITcoin (TXC) and Omni-layer tokens such as TSD. It is non-custodial: it never
        holds your funds, and nobody else can move them.
      </p>

      <h2>Your keys, your responsibility</h2>
      <ul>
        <li>
          Your recovery words and password live only on the device you use. We never see them and
          cannot recover them.
        </li>
        <li>
          If you lose your recovery words, or share them with someone else, your funds are gone or
          stolen — there is no support reset, no undo, and no chargeback.
        </li>
        <li>
          Keep an offline backup of your recovery words before you move meaningful value, and test
          that the backup works.
        </li>
      </ul>

      <h2>Beta software</h2>
      <p>
        The wallet is under active development and may contain bugs, including bugs that could cost
        you money. Send a small test amount first, and keep large balances in cold storage until
        you are comfortable with how the wallet behaves.
      </p>

      <h2>Fees</h2>
      <p>
        We do not charge you anything. Every transaction pays a network fee to the TEXITcoin
        network, and that fee is set by the network, not by us. You can type a lower fee by hand;
        it simply confirms more slowly.
      </p>

      <h2>How you use it</h2>
      <ul>
        <li>You are responsible for following the laws that apply to you where you live.</li>
        <li>
          You are responsible for the payments you send. Sent coins cannot be recalled by us or by
          the network.
        </li>
        <li>
          Don&apos;t run this wallet on a shared or compromised machine, and don&apos;t paste your
          recovery words into anything you don&apos;t fully trust.
        </li>
      </ul>

      <h2>No warranty, and our liability</h2>
      <p>
        The wallet is provided &quot;as is&quot;, with no warranty of any kind, to the fullest
        extent the law allows. To the extent the law allows, the people who built it are not liable
        for any loss — of coins, data, or profit — that comes from using it or from being unable to
        use it. Some places don&apos;t allow this, so it may not apply to you in full.
      </p>

      <h2>Changes</h2>
      <p>
        Features may be added, changed, or removed. Your coins are never locked to this wallet: any
        wallet that speaks TEXITcoin can spend them with your recovery words.
      </p>

      <h2>Questions</h2>
      <p>
        Reach us through{" "}
        <a href="https://honest.money" className="underline">
          honest.money
        </a>
        .
      </p>
    </InfoPage>
  );
}
