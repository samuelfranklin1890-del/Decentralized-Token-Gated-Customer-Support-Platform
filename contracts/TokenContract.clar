;; TokenContract.clar - SIP-010 Compliant Fungible Token for $RESOLVE
;; Enhanced with admin controls, pausing, authorized minters, and burn restrictions
;; Total supply: 1,000,000,000 tokens (with 18 decimals for precision)
;; Admin can pause/unpause, manage minters, and transfer admin role
;; Minters can mint to non-admin recipients only
;; Transfers and burns are restricted during pause
;; Uses latest Clarity syntax with improved error handling and optional types

(impl-trait 'SP2PABAF9FTAJYNFZH93XENAJ8FVY99RRM50D2JG9.sip-010-trait-ft-standard.sip-010-trait)

(define-fungible-token resolve-token u1000000000000000000000000000) ;; 1B tokens * 10^18

;; Constants
(define-constant ERR-UNAUTHORIZED u100)
(define-constant ERR-PAUSED u101)
(define-constant ERR-INVALID-AMOUNT u102)
(define-constant ERR-INVALID-RECIPIENT u103)
(define-constant ERR-NOT-MINTER u104)
(define-constant ERR-ALREADY-MINTER u105)
(define-constant ERR-MINTER-NOT_FOUND u106)
(define-constant ERR-ADMIN-ONLY u107)
(define-constant ERR-ZERO-ADDRESS u108)
(define-constant ERR-MAX_METADATA_LEN u109)
(define-constant MAX_METADATA_LEN u500)

;; Data Variables
(define-data-var admin principal tx-sender)
(define-data-var paused bool false)
(define-data-var total-minted uint u0)
(define-data-var mint-counter uint u0)

;; Maps
(define-map minters principal bool)
(define-map balances {account: principal} uint)
(define-map allowances {owner: principal, spender: principal} uint)
(define-map mint-records uint {
  amount: uint,
  recipient: principal,
  metadata: (string-utf8 500),
  timestamp: uint,
  minter: principal
})

;; Helper Functions
(define-private (is-admin)
  (is-eq tx-sender (var-get admin)))

(define-private (check-paused)
  (if (var-get paused)
    (err ERR-PAUSED)
    (ok true)))

(define-private (check-non-zero-amount (amt uint))
  (if (> amt u0)
    (ok true)
    (err ERR-INVALID-AMOUNT)))

(define-private (check-valid-recipient (recip principal))
  (if (is-eq recip (as-principal tx-sender)) ;; Prevent self-mint/transfer to deployer if needed, but allow for flexibility
    (ok true)
    (if (is-eq recip (var-get admin))
      (err ERR-INVALID-RECIPIENT)
      (ok true))))

(define-private (update-balances (from principal) (to principal) (amount uint))
  (let (
    (from-bal (get-balance from))
    (to-bal (get-balance to))
  )
  (asserts! (>= from-bal amount) (err ERR-INVALID-AMOUNT))
  (map-set balances {account: from} (- from-bal amount))
  (map-set balances {account: to} (+ to-bal amount))
  (ok true)))

;; SIP-010 Trait Functions
(define-read-only (get-name)
  (ok "Resolve Token"))

(define-read-only (get-symbol)
  (ok "RESOLVE"))

(define-read-only (get-decimals)
  (ok u18))

(define-read-only (get-balance (account principal))
  (ok (ft-get-balance resolve-token account)))

(define-read-only (get-total-supply)
  (ok (ft-get-supply resolve-token)))

(define-read-only (get-transfer-recipient (tx-id uint))
  (ok tx-id)) ;; Placeholder for SIP-010

(define-read-only (get-mint-recipient (tx-id uint))
  (ok tx-id)) ;; Placeholder

;; Public Token Functions
(define-public (transfer (amount uint) (sender principal) (recipient principal) (memo (optional (buff 34))))
  (begin
    (try! (check-paused))
    (try! (check-non-zero-amount amount))
    (try! (check-valid-recipient recipient))
    (asserts! (is-eq tx-sender sender) (err ERR-UNAUTHORIZED))
    (try! (update-balances sender recipient amount))
    (try! (ft-transfer? resolve-token amount sender recipient))
    (print {type: "transfer", amount: amount, from: sender, to: recipient})
    (ok true)))

(define-public (transfer-from (amount uint) (owner principal) (spender principal) (recipient principal) (memo (optional (buff 34))))
  (let (
    (current-allowance (get-allowance owner spender))
  )
  (begin
    (try! (check-paused))
    (try! (check-non-zero-amount amount))
    (try! (check-valid-recipient recipient))
    (asserts! (>= current-allowance amount) (err ERR-INVALID-AMOUNT))
    (try! (update-balances owner recipient amount))
    (map-set allowances {owner: owner, spender: spender} (- current-allowance amount))
    (try! (ft-transfer? resolve-token amount owner recipient))
    (print {type: "transfer-from", amount: amount, from: owner, to: recipient, spender: spender})
    (ok true))))

(define-public (approve (spender principal) (amount uint))
  (begin
    (try! (check-paused))
    (try! (check-non-zero-amount amount))
    (map-set allowances {owner: tx-sender, spender: spender} amount)
    (print {type: "approval", owner: tx-sender, spender: spender, amount: amount})
    (ok true)))

;; Minting Functions
(define-public (mint (amount uint) (recipient principal) (metadata (string-utf8 500)))
  (let (
    (metadata-buff (try! (as-max-len? (some metadata) u500)))
  )
  (begin
    (try! (check-paused))
    (try! (check-non-zero-amount amount))
    (try! (check-valid-recipient recipient))
    (asserts! (map-get? minters tx-sender) (err ERR-NOT-MINTER))
    (try! (ft-mint? resolve-token amount recipient))
    (var-set total-minted (+ (var-get total-minted) amount))
    (let (
      (counter (+ (var-get mint-counter) u1))
    )
    (map-set mint-records counter {
      amount: amount,
      recipient: recipient,
      metadata: metadata,
      timestamp: block-height,
      minter: tx-sender
    })
    (var-set mint-counter counter))
    (print {type: "mint", amount: amount, recipient: recipient, metadata: metadata})
    (ok true))))

;; Burning Functions
(define-public (burn (amount uint))
  (begin
    (try! (check-paused))
    (try! (check-non-zero-amount amount))
    (asserts! (>= (ft-get-balance resolve-token tx-sender) amount) (err ERR-INVALID-AMOUNT))
    (try! (ft-burn? resolve-token amount tx-sender))
    (var-set total-minted (- (var-get total-minted) amount))
    (print {type: "burn", amount: amount, sender: tx-sender})
    (ok true)))

;; Admin and Control Functions
(define-public (set-admin (new-admin principal))
  (begin
    (asserts! (is-admin) (err ERR-ADMIN-ONLY))
    (asserts! (not (is-eq new-admin (var-get admin))) (err ERR-UNAUTHORIZED))
    (var-set admin new-admin)
    (print {type: "admin-change", old: (var-get admin), new: new-admin})
    (ok true)))

(define-public (pause)
  (begin
    (asserts! (is-admin) (err ERR-ADMIN-ONLY))
    (asserts! (not (var-get paused)) (err ERR-PAUSED))
    (var-set paused true)
    (print {type: "pause"})
    (ok true)))

(define-public (unpause)
  (begin
    (asserts! (is-admin) (err ERR-ADMIN-ONLY))
    (asserts! (var-get paused) (err ERR-PAUSED))
    (var-set paused false)
    (print {type: "unpause"})
    (ok true)))

(define-public (add-minter (minter principal))
  (begin
    (asserts! (is-admin) (err ERR-ADMIN-ONLY))
    (asserts! (not (is-eq minter (var-get admin))) (err ERR-INVALID-RECIPIENT))
    (asserts! (not (map-get? minters minter)) (err ERR-ALREADY-MINTER))
    (map-set minters minter true)
    (print {type: "add-minter", minter: minter})
    (ok true)))

(define-public (remove-minter (minter principal))
  (begin
    (asserts! (is-admin) (err ERR-ADMIN-ONLY))
    (asserts! (map-get? minters minter) (err ERR-MINTER-NOT_FOUND))
    (map-set minters minter false)
    (print {type: "remove-minter", minter: minter})
    (ok true)))

;; Read-Only Helper Functions
(define-read-only (get-admin)
  (ok (var-get admin)))

(define-read-only (is-paused)
  (ok (var-get paused)))

(define-read-only (is-minter (account principal))
  (ok (map-get? minters account)))

(define-read-only (get-allowance (owner principal) (spender principal))
  (ok (unwrap-panic (map-get? allowances {owner: owner, spender: spender}))))

(define-read-only (get-mint-record (id uint))
  (ok (map-get? mint-records id)))

(define-read-only (get-total-minted)
  (ok (var-get total-minted)))

;; Initialization (called on deploy)
(begin
  (map-set minters (var-get admin) true) ;; Admin is initial minter
  (ok true))