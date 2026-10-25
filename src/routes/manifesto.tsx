import { createFileRoute } from "@tanstack/react-router";
import { InfoPage } from "@/components/site/InfoPage";

export const Route = createFileRoute("/manifesto")({
  head: () => ({
    meta: [
      { title: "Manifesto — TEXITcoin Wallet" },
      {
        name: "description",
        content:
          "Why the TEXITcoin wallet is built the way it is: your keys, open code, honest fees, and community-run infrastructure.",
      },
      { property: "og:title", content: "Manifesto — TEXITcoin Wallet" },
      {
        property: "og:description",
        content:
          "Why the TEXITcoin wallet is built the way it is: your keys, open code, honest fees, and community-run infrastructure.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "twitter:title", content: "Manifesto — TEXITcoin Wallet" },
      {
        name: "twitter:description",
        content:
          "Why the TEXITcoin wallet is built the way it is: your keys, open code, honest fees, and community-run infrastructure.",
      },
    ],
  }),
  component: Manifesto,
});

function Manifesto() {
  return (
    <InfoPage title="Manifesto" updated="October 25, 2026">
      <p>
        Money should be honest, open, and owned by the people who actually use it. That is the whole
        argument, and everything below follows from it.
      </p>

      <h2>Your keys or nobody&apos;s</h2>
      <p>
        If somebody else holds your coins, they are not your coins — they are a promise. This wallet
        keeps the keys on your device, so the only person who can spend them is you. It also means
        there is no help desk that can rescue you: the backup is the safety net, so make one.
      </p>

      <h2>Open beats black boxes</h2>
      <p>
        The tools you trust with value should be inspectable. We would rather publish how something
        works and be checked than ask for faith.
      </p>

      <h2>Fees that make sense</h2>
      <p>
        A fee should pay for real work on the network and nothing else. We don&apos;t add a markup,
        we don&apos;t hide a cut, and you can always see and edit what you&apos;re paying before you
        sign.
      </p>

      <h2>Infrastructure the community runs</h2>
      <p>
        Nodes, explorers, price feeds and wallets should not be single points of failure owned by
        someone who can change the rules on you. We run our own, and we document them so anyone else
        can run theirs too.
      </p>

      <h2>One ecosystem, several networks</h2>
      <p>
        TEXITcoin (TXC) is the base layer and the token workhorse, Texas Stable Dollar (TSD) is the
        pegged unit people actually get paid in, ISK runs on the same rules with its own address
        path, and ZCU brings its own flavour. They are all part of the same honest-money idea: tools
        and apps that stay useful to the people using them.
      </p>

      <h2>Build it, don&apos;t beg for it</h2>
      <p>
        Wallets, bulk payouts, watch-only monitoring, hardware signing — if the feature that makes
        money usable for you doesn&apos;t exist yet, we build it and ship it, then tell you exactly
        what is still untested.
      </p>

      <h2>Start here</h2>
      <ul>
        <li>
          TEXITcoin blockchain and Omni layer 2:{" "}
          <a href="https://texitcoin.org/build" className="underline">
            texitcoin.org/build
          </a>
        </li>
        <li>
          ZCU: <a href="https://zerochill.com/build" className="underline">zerochill.com/build</a>
        </li>
        <li>
          The umbrella:{" "}
          <a href="https://honest.money" className="underline">
            honest.money
          </a>
        </li>
      </ul>
    </InfoPage>
  );
}
