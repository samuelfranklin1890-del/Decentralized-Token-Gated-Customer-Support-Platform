;; ResolutionContract.clar
;; Core contract for managing complaint resolutions in SupportResolve platform.
;; Handles proposal submissions, voting, acceptance, reward distribution, and integrations.
;; Assumes existence of external contracts: TokenContract, UserRegistry, ComplaintContract.

;; Constants
(define-constant ERR-UNAUTHORIZED u100)
(define-constant ERR-NOT-FOUND u101)
(define-constant ERR-ALREADY-ACCEPTED u102)
(define-constant ERR-INVALID-COMPLAINT u103)
(define-constant ERR-INSUFFICIENT-REPUTATION u104)
(define-constant ERR-PAUSED u105)
(define-constant ERR-INVALID-BOUNTY u106)
(define-constant ERR-ALREADY-PROPOSED u107)
(define-constant ERR-VOTE-EXPIRED u108)
(define-constant ERR-INVALID-VOTE u109)
(define-constant ERR-NO-BOUNTY u110)
(define-constant MIN-REPUTATION-TO-PROPOSE u50)
(define-constant BASE-REWARD u100)
(define-constant VOTING_PERIOD u144) ;; ~1 day in blocks

;; Data Variables
(define-data-var contract-paused bool false)
(define-data-var admin principal tx-sender)
(define-data-var next-resolution-id uint u1)
(define-data-var next-vote-id uint u1)

;; Data Maps
(define-map resolutions
  uint ;; resolution-id
  {
    complaint-id: uint,
    resolver: principal,
    solution: (string-utf8 1000),
    accepted: bool,
    timestamp: uint,
    bounty-claimed: bool,
    vote-count: uint,
    vote-end-block: uint
  }
)

(define-map proposals-by-complaint
  uint ;; complaint-id
  (list 10 uint) ;; list of resolution-ids
)

(define-map votes
  { resolution-id: uint, voter: principal }
  {
    vote: bool, ;; true for approve, false for reject
    timestamp: uint
  }
)

(define-map resolution-votes-summary
  uint ;; resolution-id
  {
    approvals: uint,
    rejections: uint
  }
)

;; Private Functions
(define-private (is-admin (caller principal))
  (is-eq caller (var-get admin))
)

(define-private (get-complaint-owner (complaint-id uint))
  (contract-call? .ComplaintContract get-complaint-owner complaint-id)
)

(define-private (get-user-reputation (user principal))
  (contract-call? .UserRegistry get-reputation user)
)

(define-private (update-reputation (user principal) (delta int))
  (contract-call? .UserRegistry update-reputation user delta)
)

(define-private (mint-reward (recipient principal) (amount uint))
  (contract-call? .TokenContract mint amount recipient)
)

(define-private (transfer-bounty (complaint-id uint) (recipient principal))
  (contract-call? .ComplaintContract claim-bounty complaint-id recipient)
)

(define-private (is-complaint-open (complaint-id uint))
  (contract-call? .ComplaintContract is-open complaint-id)
)

;; Public Functions
(define-public (pause-contract)
  (begin
    (asserts! (is-admin tx-sender) (err ERR-UNAUTHORIZED))
    (var-set contract-paused true)
    (ok true)
  )
)

(define-public (unpause-contract)
  (begin
    (asserts! (is-admin tx-sender) (err ERR-UNAUTHORIZED))
    (var-set contract-paused false)
    (ok true)
  )
)

(define-public (set-admin (new-admin principal))
  (begin
    (asserts! (is-admin tx-sender) (err ERR-UNAUTHORIZED))
    (var-set admin new-admin)
    (ok true)
  )
)

(define-public (propose-resolution (complaint-id uint) (solution (string-utf8 1000)))
  (let
    (
      (reputation (unwrap! (get-user-reputation tx-sender) (err ERR-NOT-FOUND)))
      (res-id (var-get next-resolution-id))
      (current-proposals (default-to (list) (map-get? proposals-by-complaint complaint-id)))
    )
    (asserts! (not (var-get contract-paused)) (err ERR-PAUSED))
    (asserts! (is-complaint-open complaint-id) (err ERR-INVALID-COMPLAINT))
    (asserts! (>= reputation MIN-REPUTATION-TO-PROPOSE) (err ERR-INSUFFICIENT-REPUTATION))
    (asserts! (not (is-some (index-of current-proposals res-id))) (err ERR-ALREADY-PROPOSED))
    (map-set resolutions res-id
      {
        complaint-id: complaint-id,
        resolver: tx-sender,
        solution: solution,
        accepted: false,
        timestamp: block-height,
        bounty-claimed: false,
        vote-count: u0,
        vote-end-block: (+ block-height VOTING_PERIOD)
      }
    )
    (map-set proposals-by-complaint complaint-id (append current-proposals res-id))
    (var-set next-resolution-id (+ res-id u1))
    (ok res-id)
  )
)

(define-public (vote-on-resolution (res-id uint) (approve bool))
  (let
    (
      (resolution (unwrap! (map-get? resolutions res-id) (err ERR-NOT-FOUND)))
      (vote-summary (default-to {approvals: u0, rejections: u0} (map-get? resolution-votes-summary res-id)))
    )
    (asserts! (not (var-get contract-paused)) (err ERR-PAUSED))
    (asserts! (< block-height (get vote-end-block resolution)) (err ERR-VOTE-EXPIRED))
    (asserts! (not (get accepted resolution)) (err ERR-ALREADY-ACCEPTED))
    (asserts! (is-none (map-get? votes {resolution-id: res-id, voter: tx-sender})) (err ERR-INVALID-VOTE))
    (map-set votes {resolution-id: res-id, voter: tx-sender}
      {
        vote: approve,
        timestamp: block-height
      }
    )
    (if approve
      (map-set resolution-votes-summary res-id (merge vote-summary {approvals: (+ (get approvals vote-summary) u1)}))
      (map-set resolution-votes-summary res-id (merge vote-summary {rejections: (+ (get rejections vote-summary) u1)}))
    )
    (map-set resolutions res-id (merge resolution {vote-count: (+ (get vote-count resolution) u1)}))
    (ok true)
  )
)

(define-public (accept-resolution (res-id uint))
  (let
    (
      (resolution (unwrap! (map-get? resolutions res-id) (err ERR-NOT-FOUND)))
      (complaint-id (get complaint-id resolution))
      (resolver (get resolver resolution))
      (vote-summary (default-to {approvals: u0, rejections: u0} (map-get? resolution-votes-summary res-id)))
      (bounty (unwrap! (contract-call? .ComplaintContract get-bounty complaint-id) (err ERR-NO-BOUNTY)))
      (reward-amount (+ BASE-REWARD bounty))
    )
    (asserts! (not (var-get contract-paused)) (err ERR-PAUSED))
    (asserts! (is-eq tx-sender (unwrap! (get-complaint-owner complaint-id) (err ERR-NOT-FOUND))) (err ERR-UNAUTHORIZED))
    (asserts! (not (get accepted resolution)) (err ERR-ALREADY-ACCEPTED))
    (asserts! (>= (get approvals vote-summary) (get rejections vote-summary)) (err ERR-INVALID-VOTE))
    (map-set resolutions res-id (merge resolution {accepted: true}))
    (try! (mint-reward resolver BASE-REWARD))
    (if (> bounty u0)
      (try! (transfer-bounty complaint-id resolver))
      true
    )
    (try! (update-reputation resolver i10)) ;; Positive delta
    (try! (contract-call? .ComplaintContract close-complaint complaint-id))
    (ok reward-amount)
  )
)

(define-public (reject-resolution (res-id uint))
  (let
    (
      (resolution (unwrap! (map-get? resolutions res-id) (err ERR-NOT-FOUND)))
      (complaint-id (get complaint-id resolution))
      (resolver (get resolver resolution))
    )
    (asserts! (not (var-get contract-paused)) (err ERR-PAUSED))
    (asserts! (is-eq tx-sender (unwrap! (get-complaint-owner complaint-id) (err ERR-NOT-FOUND))) (err ERR-UNAUTHORIZED))
    (asserts! (not (get accepted resolution)) (err ERR-ALREADY-ACCEPTED))
    (map-set resolutions res-id (merge resolution {accepted: false}))
    (try! (update-reputation resolver i-5)) ;; Negative delta
    (ok true)
  )
)

;; Read-Only Functions
(define-read-only (get-resolution-details (res-id uint))
  (map-get? resolutions res-id)
)

(define-read-only (get-proposals-for-complaint (complaint-id uint))
  (map-get? proposals-by-complaint complaint-id)
)

(define-read-only (get-vote-summary (res-id uint))
  (map-get? resolution-votes-summary res-id)
)

(define-read-only (get-user-vote (res-id uint) (voter principal))
  (map-get? votes {resolution-id: res-id, voter: voter})
)

(define-read-only (is-contract-paused)
  (var-get contract-paused)
)

(define-read-only (get-admin)
  (var-get admin)
)

(define-read-only (get-next-resolution-id)
  (var-get next-resolution-id)
)