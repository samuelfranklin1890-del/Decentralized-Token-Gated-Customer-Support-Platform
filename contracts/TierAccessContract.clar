;; TierAccessContract.clar
;; Decentralized Token-Gated Access Management for SupportResolve
;; Manages premium support tiers with token staking/burning, access verification,
;; tier definitions, renewals, and admin controls. Integrates with TokenContract for $RESOLVE tokens.

;; Constants
(define-constant ERR-UNAUTHORIZED (err u100))
(define-constant ERR-INVALID-TIER (err u101))
(define-constant ERR-INSUFFICIENT-TOKENS (err u102))
(define-constant ERR-ALREADY-UNLOCKED (err u103))
(define-constant ERR-ACCESS-EXPIRED (err u104))
(define-constant ERR-INVALID-DURATION (err u105))
(define-constant ERR-TIER-NOT-FOUND (err u106))
(define-constant ERR-ADMIN-ONLY (err u107))
(define-constant ERR-STAKE-FAILED (err u108))
(define-constant ERR-UNSTAKE-UNAUTHORIZED (err u109))
(define-constant ERR-MAX-TIERS-EXCEEDED (err u110))

;; Data Maps
(define-map tiers-map
  (string-ascii 20)
  {
    required-tokens: uint,
    description: (string-utf8 200),
    access-type: (string-ascii 10),
    duration-blocks: uint,
    max-users: uint
  }
)

(define-map user-access
  principal
  {
    tiers: (list 10 {tier-name: (string-ascii 20), unlocked-at: uint, expires-at: uint, active: bool}),
    staked-amounts: (list 10 {tier-name: (string-ascii 20), amount: uint})
  }
)

(define-map tier-users-count (string-ascii 20) uint)

(define-data-var contract-admin principal tx-sender)

;; Private Helpers
(define-private (is-admin)
  (is-eq (var-get contract-admin) tx-sender)
)

(define-private (check-admin)
  (asserts! (is-admin) ERR-ADMIN-ONLY)
)

(define-private (valid-duration (duration uint))
  (or (is-eq duration u0) (and (> duration u0) (<= duration u525600)))
)

(define-private (get-user-data (user principal))
  (default-to
    {tiers: (list), staked-amounts: (list)}
    (map-get? user-access user)
  )
)

(define-private (get-user-access-entry (user principal) (tier-name (string-ascii 20)))
  (fold
    (lambda (entry result)
      (if (is-eq (get tier-name entry) tier-name)
        (some entry)
        result
      )
    )
    (get tiers (get-user-data user))
    none
  )
)

(define-private (replace-or-append-tier (current-list (list 10 {tier-name: (string-ascii 20), unlocked-at: uint, expires-at: uint, active: bool}))
                                        (new-entry {tier-name: (string-ascii 20), unlocked-at: uint, expires-at: uint, active: bool}))
  (let ((existing-index (index-of current-list new-entry)))
    (if (is-some existing-index)
      (unwrap-panic (replace-at current-list (unwrap-panic existing-index) new-entry))
      (unwrap-panic (as-max-len? (append current-list new-entry) u10))
    )
  )
)

(define-private (deactivate-tier-entry (entry {tier-name: (string-ascii 20), unlocked-at: uint, expires-at: uint, active: bool}) (target-name (string-ascii 20)))
  (if (is-eq (get tier-name entry) target-name)
    (merge entry {active: false})
    entry
  )
)

;; Public Functions: Tier Management
(define-public (define-tier
    (name (string-ascii 20))
    (required-tokens uint)
    (description (string-utf8 200))
    (access-type (string-ascii 10))
    (duration-blocks uint)
    (max-users uint))
  (begin
    (check-admin)
    (asserts! (is-none (map-get? tiers-map name)) ERR-INVALID-TIER)
    (asserts! (or (is-eq access-type "burn") (is-eq access-type "stake")) ERR-INVALID-TIER)
    (asserts! (valid-duration duration-blocks) ERR-INVALID-DURATION)
    (asserts! (> required-tokens u0) ERR-INVALID-TIER)
    (map-set tiers-map name
      {
        required-tokens: required-tokens,
        description: description,
        access-type: access-type,
        duration-blocks: duration-blocks,
        max-users: max-users
      }
    )
    (map-set tier-users-count name u0)
    (ok true)
  )
)

(define-public (update-tier
    (name (string-ascii 20))
    (required-tokens uint)
    (description (string-utf8 200))
    (access-type (string-ascii 10))
    (duration-blocks uint)
    (max-users uint))
  (let ((existing (map-get? tiers-map name)))
    (asserts! (is-some existing) ERR-TIER-NOT-FOUND)
    (check-admin)
    (asserts! (or (is-eq access-type "burn") (is-eq access-type "stake")) ERR-INVALID-TIER)
    (asserts! (valid-duration duration-blocks) ERR-INVALID-DURATION)
    (map-set tiers-map name
      (merge (unwrap-panic existing)
        {
          required-tokens: required-tokens,
          description: description,
          access-type: access-type,
          duration-blocks: duration-blocks,
          max-users: max-users
        }
      )
    )
    (ok true)
  )
)

(define-public (remove-tier (name (string-ascii 20)))
  (begin
    (check-admin)
    (asserts! (is-some (map-get? tiers-map name)) ERR-TIER-NOT-FOUND)
    (map-delete tiers-map name)
    (map-delete tier-users-count name)
    (ok true)
  )
)

(define-public (set-admin (new-admin principal))
  (begin
    (check-admin)
    (var-set contract-admin new-admin)
    (ok true)
  )
)

;; Public Functions: User Access
(define-public (unlock-tier (name (string-ascii 20)))
  (let*
    (
      (tier (unwrap! (map-get? tiers-map name) ERR-TIER-NOT-FOUND))
      (user tx-sender)
      (user-data (get-user-data user))
      (existing-entry (get-user-access-entry user name))
      (current-count (default-to u0 (map-get? tier-users-count name)))
      (is-permanent (is-eq (get duration-blocks tier) u0))
      (expires-at (if is-permanent u0 (+ block-height (get duration-blocks tier))))
      (is-full (and (> (get max-users tier) u0) (>= current-count (get max-users tier))))
    )
    (asserts! (not (and (is-some existing-entry) (get active (unwrap-panic existing-entry)))) ERR-ALREADY-UNLOCKED)
    (asserts! (not is-full) ERR-INVALID-TIER)
    (asserts! (>= (unwrap-panic (contract-call? .TokenContract get-balance user)) (get required-tokens tier)) ERR-INSUFFICIENT-TOKENS)
    (if (is-eq (get access-type tier) "burn")
      (try! (contract-call? .TokenContract burn (get required-tokens tier) user))
      (try! (contract-call? .TokenContract transfer (get required-tokens tier) user (as-contract tx-sender)))
    )
    (let
      (
        (new-entry {tier-name: name, unlocked-at: block-height, expires-at: expires-at, active: true})
        (updated-tiers (replace-or-append-tier (get tiers user-data) new-entry))
        (updated-staked
          (if (is-eq (get access-type tier) "stake")
            (unwrap-panic (as-max-len? (append (get staked-amounts user-data) {tier-name: name, amount: (get required-tokens tier)}) u10))
            (get staked-amounts user-data)
          )
        )
        (updated-data {tiers: updated-tiers, staked-amounts: updated-staked})
      )
      (map-set user-access user updated-data)
      (map-set tier-users-count name (+ current-count u1))
      (ok expires-at)
    )
  )
)

(define-public (renew-tier (name (string-ascii 20)))
  (let*
    (
      (tier (unwrap! (map-get? tiers-map name) ERR-TIER-NOT-FOUND))
      (user tx-sender)
      (user-data (get-user-data user))
      (existing-entry (unwrap! (get-user-access-entry user name) ERR-INVALID-TIER))
      (is-permanent (is-eq (get duration-blocks tier) u0))
      (new-expires (if is-permanent u0 (+ block-height (get duration-blocks tier))))
      (is-expired (or (not (get active existing-entry))
                      (and (not is-permanent) (> block-height (get expires-at existing-entry)))))
    )
    (asserts! is-expired ERR-ALREADY-UNLOCKED)
    (asserts! (>= (unwrap-panic (contract-call? .TokenContract get-balance user)) (get required-tokens tier)) ERR-INSUFFICIENT-TOKENS)
    (if (is-eq (get access-type tier) "burn")
      (try! (contract-call? .TokenContract burn (get required-tokens tier) user))
      (ok true)
    )
    (let
      (
        (updated-entry (merge existing-entry {expires-at: new-expires, active: true}))
        (updated-tiers (replace-or-append-tier (get tiers user-data) updated-entry))
        (updated-data {tiers: updated-tiers, staked-amounts: (get staked-amounts user-data)})
      )
      (map-set user-access user updated-data)
      (ok new-expires)
    )
  )
)

(define-public (revoke-access (name (string-ascii 20)))
  (let
    (
      (tier (unwrap! (map-get? tiers-map name) ERR-TIER-NOT-FOUND))
      (user tx-sender)
      (user-data (get-user-data user))
      (existing-entry (unwrap! (get-user-access-entry user name) ERR-INVALID-TIER))
      (current-count (default-to u0 (map-get? tier-users-count name)))
    )
    (asserts! (get active existing-entry) ERR-INVALID-TIER)
    (if (is-eq (get access-type tier) "stake")
      (try! (as-contract (contract-call? .TokenContract transfer (get required-tokens tier) tx-sender user)))
      (ok true)
    )
    (let
      (
        (updated-tiers (map (lambda (e) (deactivate-tier-entry e name)) (get tiers user-data)))
        (updated-staked (filter (lambda (s) (not (is-eq (get tier-name s) name))) (get staked-amounts user-data)))
        (updated-data {tiers: updated-tiers, staked-amounts: updated-staked})
      )
      (map-set user-access user updated-data)
      (map-set tier-users-count name (- current-count u1))
      (ok true)
    )
  )
)

;; Read-Only Functions
(define-read-only (get-tier (name (string-ascii 20)))
  (map-get? tiers-map name)
)

(define-read-only (get-user-access-list (user principal))
  (get tiers (get-user-data user))
)

(define-read-only (check-tier-access (user principal) (name (string-ascii 20)))
  (let
    (
      (tier (map-get? tiers-map name))
      (entry (get-user-access-entry user name))
    )
    (if (is-none tier)
      (ok false)
      (if (is-none entry)
        (ok false)
        (let ((e (unwrap-panic entry)))
          (ok (and
                (get active e)
                (or
                  (is-eq (get duration-blocks (unwrap-panic tier)) u0)
                  (<= block-height (get expires-at e))
                )
              )
          )
        )
      )
    )
  )
)

(define-read-only (get-tier-user-count (name (string-ascii 20)))
  (default-to u0 (map-get? tier-users-count name))
)