.PHONY: install check test e2e demo attack verify dev build fuzz

install: ## install JavaScript packages
	npm ci

check: ## format, lint, types, contract tests and builds
	bash scripts/check.sh
	npm run lint
	npm run check

test: ## every offline test
	cargo test --workspace --locked
	npm test

e2e: ## the app in a browser, against testnet
	npm run e2e -w web

demo: ## one payment of each kind, live on testnet
	npm run demo

attack: ## the attack lab, live on testnet
	npm run attack

verify: ## check deployments.json against public ledgers, no keys needed
	npm run verify

dev: ## the quote service and the web app
	npm run start -w service & trap "kill $$!" EXIT; npm run dev -w web

build:
	npm run build -w web

fuzz: ## needs nightly Rust and cargo-fuzz
	cargo +nightly fuzz run cctp_parse -- -max_total_time=60
