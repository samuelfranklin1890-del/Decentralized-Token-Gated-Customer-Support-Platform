// TierAccessContract.test.ts
// Mock tests for TierAccessContract.clar using TypeScript and Vitest
// Well-typed interfaces, mocked contract state, comprehensive test suite

import { describe, expect, it, vi, beforeEach } from "vitest";

// Interfaces for type safety
interface ClarityResponse<T> {
  ok: boolean;
  value: T | number; // number for error codes
}

interface Tier {
  name: string;
  requiredTokens: number;
  description: string;
  accessType: "burn" | "stake";
  durationBlocks: number;
  maxUsers: number;
}

interface UserAccessEntry {
  tierName: string;
  unlockedAt: number;
  expiresAt: number;
  active: boolean;
}

interface StakedAmount {
  tierName: string;
  amount: number;
}

interface UserAccess {
  tiers: UserAccessEntry[];
  stakedAmounts: StakedAmount[];
}

interface ContractState {
  tiers: Map<string, Tier>;
  userAccess: Map<string, UserAccess>;
  tierUsersCount: Map<string, number>;
  admin: string;
  nextTierId: number;
}

// Mock TokenContract for integration simulation
class TokenContractMock {
  private balances: Map<string, number> = new Map([["contract", 0]]);

  getBalance(account: string): ClarityResponse<number> {
    return { ok: true, value: this.balances.get(account) ?? 0 };
  }

  burn(amount: number, account: string): ClarityResponse<boolean> {
    const balance = this.balances.get(account) ?? 0;
    if (balance < amount) {
      return { ok: false, value: 102 }; // Insufficient
    }
    this.balances.set(account, balance - amount);
    return { ok: true, value: true };
  }

  transfer(amount: number, sender: string, recipient: string): ClarityResponse<boolean> {
    const senderBalance = this.balances.get(sender) ?? 0;
    if (senderBalance < amount) {
      return { ok: false, value: 102 };
    }
    this.balances.set(sender, senderBalance - amount);
    const recipientBalance = this.balances.get(recipient) ?? 0;
    this.balances.set(recipient, recipientBalance + amount);
    return { ok: true, value: true };
  }
}

// Mock contract implementation
class TierAccessContractMock {
  private state: ContractState = {
    tiers: new Map(),
    userAccess: new Map(),
    tierUsersCount: new Map(),
    admin: "deployer",
    nextTierId: 1,
  };

  private tokenContract: TokenContractMock = new TokenContractMock();

  private ERR_UNAUTHORIZED = 100;
  private ERR_INVALID_TIER = 101;
  private ERR_INSUFFICIENT_TOKENS = 102;
  private ERR_ALREADY_UNLOCKED = 103;
  private ERR_ACCESS_EXPIRED = 104;
  private ERR_INVALID_DURATION = 105;
  private ERR_TIER_NOT_FOUND = 106;
  private ERR_ADMIN_ONLY = 107;
  private ERR_STAKE_FAILED = 108;
  private ERR_UNSTAKE_UNAUTHORIZED = 109;
  private ERR_MAX_TIERS_EXCEEDED = 110;

  private currentBlockHeight = 100; // Mock block height

  // Helper to advance block height
  advanceBlocks(blocks: number): void {
    this.currentBlockHeight += blocks;
  }

  isAdmin(caller: string): boolean {
    return caller === this.state.admin;
  }

  // Public Functions: Tier Management
  defineTier(
    caller: string,
    name: string,
    requiredTokens: number,
    description: string,
    accessType: "burn" | "stake",
    durationBlocks: number,
    maxUsers: number
  ): ClarityResponse<boolean> {
    if (!this.isAdmin(caller)) {
      return { ok: false, value: this.ERR_ADMIN_ONLY };
    }
    if (this.state.tiers.has(name)) {
      return { ok: false, value: this.ERR_INVALID_TIER };
    }
    if (accessType !== "burn" && accessType !== "stake") {
      return { ok: false, value: this.ERR_INVALID_TIER };
    }
    if (durationBlocks !== 0 && (durationBlocks < 1 || durationBlocks > 525600)) {
      return { ok: false, value: this.ERR_INVALID_DURATION };
    }
    if (requiredTokens <= 0) {
      return { ok: false, value: this.ERR_INVALID_TIER };
    }

    const tier: Tier = {
      name,
      requiredTokens,
      description,
      accessType,
      durationBlocks,
      maxUsers,
    };
    this.state.tiers.set(name, tier);
    this.state.tierUsersCount.set(name, 0);
    return { ok: true, value: true };
  }

  updateTier(
    caller: string,
    name: string,
    requiredTokens: number,
    description: string,
    accessType: "burn" | "stake",
    durationBlocks: number,
    maxUsers: number
  ): ClarityResponse<boolean> {
    if (!this.isAdmin(caller)) {
      return { ok: false, value: this.ERR_ADMIN_ONLY };
    }
    const existingTier = this.state.tiers.get(name);
    if (!existingTier) {
      return { ok: false, value: this.ERR_TIER_NOT_FOUND };
    }
    if (accessType !== "burn" && accessType !== "stake") {
      return { ok: false, value: this.ERR_INVALID_TIER };
    }
    if (durationBlocks !== 0 && (durationBlocks < 1 || durationBlocks > 525600)) {
      return { ok: false, value: this.ERR_INVALID_DURATION };
    }

    const updatedTier: Tier = {
      ...existingTier,
      requiredTokens,
      description,
      accessType,
      durationBlocks,
      maxUsers,
    };
    this.state.tiers.set(name, updatedTier);
    return { ok: true, value: true };
  }

  removeTier(caller: string, name: string): ClarityResponse<boolean> {
    if (!this.isAdmin(caller)) {
      return { ok: false, value: this.ERR_ADMIN_ONLY };
    }
    if (!this.state.tiers.has(name)) {
      return { ok: false, value: this.ERR_TIER_NOT_FOUND };
    }
    this.state.tiers.delete(name);
    this.state.tierUsersCount.delete(name);
    return { ok: true, value: true };
  }

  setAdmin(caller: string, newAdmin: string): ClarityResponse<boolean> {
    if (!this.isAdmin(caller)) {
      return { ok: false, value: this.ERR_ADMIN_ONLY };
    }
    this.state.admin = newAdmin;
    return { ok: true, value: true };
  }

  // Public Functions: User Access
  unlockTier(caller: string, name: string): ClarityResponse<number> {
    const tier = this.state.tiers.get(name);
    if (!tier) {
      return { ok: false, value: this.ERR_TIER_NOT_FOUND };
    }

    let userAccess = this.state.userAccess.get(caller) ?? { tiers: [], stakedAmounts: [] };
    const existingAccess = userAccess.tiers.find((entry) => entry.tierName === name && entry.active);
    if (existingAccess) {
      return { ok: false, value: this.ERR_ALREADY_UNLOCKED };
    }

    const currentCount = this.state.tierUsersCount.get(name) ?? 0;
    const isFull = tier.maxUsers > 0 && currentCount >= tier.maxUsers;
    if (isFull) {
      return { ok: false, value: this.ERR_INVALID_TIER };
    }

    const userBalance = this.tokenContract.getBalance(caller).value as number;
    if (userBalance < tier.requiredTokens) {
      return { ok: false, value: this.ERR_INSUFFICIENT_TOKENS };
    }

    // Simulate burn or stake
    let updatedStaked = userAccess.stakedAmounts;
    if (tier.accessType === "burn") {
      const burnResult = this.tokenContract.burn(tier.requiredTokens, caller);
      if (!burnResult.ok) {
        return { ok: false, value: burnResult.value as number };
      }
    } else {
      const transferResult = this.tokenContract.transfer(tier.requiredTokens, caller, "contract");
      if (!transferResult.ok) {
        return { ok: false, value: this.ERR_STAKE_FAILED };
      }
      updatedStaked = userAccess.stakedAmounts
        .filter((s) => s.tierName !== name)
        .concat({ tierName: name, amount: tier.requiredTokens });
    }

    const expiresAt = tier.durationBlocks === 0 ? 0 : this.currentBlockHeight + tier.durationBlocks;
    const newEntry: UserAccessEntry = {
      tierName: name,
      unlockedAt: this.currentBlockHeight,
      expiresAt,
      active: true,
    };

    const updatedTiers = userAccess.tiers
      .filter((entry) => entry.tierName !== name)
      .concat(newEntry);
    const updatedUser: UserAccess = {
      tiers: updatedTiers,
      stakedAmounts: updatedStaked,
    };
    this.state.userAccess.set(caller, updatedUser);

    this.state.tierUsersCount.set(name, currentCount + 1);
    return { ok: true, value: expiresAt };
  }

  renewTier(caller: string, name: string): ClarityResponse<number> {
    const tier = this.state.tiers.get(name);
    if (!tier) {
      return { ok: false, value: this.ERR_TIER_NOT_FOUND };
    }

    let userAccess = this.state.userAccess.get(caller) ?? { tiers: [], stakedAmounts: [] };
    const existingAccessIndex = userAccess.tiers.findIndex((a) => a.tierName === name);
    if (existingAccessIndex === -1) {
      return { ok: false, value: this.ERR_INVALID_TIER };
    }

    const existing = userAccess.tiers[existingAccessIndex];
    const isExpired = !existing.active || (existing.expiresAt > 0 && this.currentBlockHeight > existing.expiresAt);
    if (!isExpired) {
      return { ok: false, value: this.ERR_ALREADY_UNLOCKED };
    }

    const userBalance = this.tokenContract.getBalance(caller).value as number;
    if (userBalance < tier.requiredTokens) {
      return { ok: false, value: this.ERR_INSUFFICIENT_TOKENS };
    }

    // Simulate renew cost (burn/stake again)
    if (tier.accessType === "burn") {
      const burnResult = this.tokenContract.burn(tier.requiredTokens, caller);
      if (!burnResult.ok) {
        return { ok: false, value: burnResult.value as number };
      }
    }

    const expiresAt = tier.durationBlocks === 0 ? 0 : this.currentBlockHeight + tier.durationBlocks;
    const updated: UserAccessEntry = { ...existing, expiresAt, active: true };
    userAccess.tiers[existingAccessIndex] = updated;
    this.state.userAccess.set(caller, userAccess);
    return { ok: true, value: expiresAt };
  }

  revokeAccess(caller: string, name: string): ClarityResponse<boolean> {
    const tier = this.state.tiers.get(name);
    if (!tier) {
      return { ok: false, value: this.ERR_TIER_NOT_FOUND };
    }

    let userAccess = this.state.userAccess.get(caller) ?? { tiers: [], stakedAmounts: [] };
    const existingAccessIndex = userAccess.tiers.findIndex((a) => a.tierName === name);
    if (existingAccessIndex === -1 || !userAccess.tiers[existingAccessIndex].active) {
      return { ok: false, value: this.ERR_INVALID_TIER };
    }

    const currentCount = this.state.tierUsersCount.get(name) ?? 0;
    if (tier.accessType === "stake") {
      // Simulate unstake
      this.tokenContract.transfer(tier.requiredTokens, "contract", caller);
      userAccess.stakedAmounts = userAccess.stakedAmounts.filter((s) => s.tierName !== name);
    }

    userAccess.tiers[existingAccessIndex] = { ...userAccess.tiers[existingAccessIndex], active: false };
    this.state.userAccess.set(caller, userAccess);
    this.state.tierUsersCount.set(name, currentCount - 1);
    return { ok: true, value: true };
  }

  // Read-Only Functions
  getTier(name: string): ClarityResponse<Tier | null> {
    return { ok: true, value: this.state.tiers.get(name) ?? null };
  }

  getUserAccessList(user: string): ClarityResponse<UserAccessEntry[]> {
    return { ok: true, value: this.state.userAccess.get(user)?.tiers ?? [] };
  }

  checkTierAccess(user: string, name: string): ClarityResponse<boolean> {
    const tier = this.state.tiers.get(name);
    if (!tier) {
      return { ok: false, value: this.ERR_TIER_NOT_FOUND };
    }

    const userAccess = this.state.userAccess.get(user);
    const access = userAccess?.tiers.find((a) => a.tierName === name);
    if (!access || !access.active) {
      return { ok: true, value: false };
    }

    const isExpired = access.expiresAt > 0 && this.currentBlockHeight > access.expiresAt;
    return { ok: true, value: !isExpired };
  }

  getTierUserCount(name: string): ClarityResponse<number> {
    return { ok: true, value: this.state.tierUsersCount.get(name) ?? 0 };
  }

  // Fund user for tests
  fundUser(user: string, amount: number): void {
    this.tokenContract.balances.set(user, (this.tokenContract.balances.get(user) ?? 0) + amount);
  }
}

// Test setup
const accounts = {
  deployer: "deployer",
  admin: "admin",
  user1: "wallet_1",
  user2: "wallet_2",
};

describe("TierAccessContractMock", () => {
  let contract: TierAccessContractMock;

  beforeEach(() => {
    contract = new TierAccessContractMock();
    vi.resetAllMocks();
    // Fund users
    contract.fundUser(accounts.user1, 10000);
    contract.fundUser(accounts.user2, 10000);
  });

  it("should define a new tier as admin", () => {
    const result = contract.defineTier(
      accounts.deployer,
      "premium-chat",
      100,
      "Virtual chat access",
      "burn",
      1000,
      10
    );
    expect(result).toEqual({ ok: true, value: true });
    const tier = contract.getTier("premium-chat").value as Tier;
    expect(tier.name).toBe("premium-chat");
    expect(tier.requiredTokens).toBe(100);
    expect(tier.accessType).toBe("burn");
  });

  it("should prevent non-admin from defining tier", () => {
    const result = contract.defineTier(
      accounts.user1,
      "invalid-tier",
      100,
      "Test",
      "burn",
      1000,
      10
    );
    expect(result).toEqual({ ok: false, value: 107 });
  });

  it("should update an existing tier as admin", () => {
    contract.defineTier(accounts.deployer, "test-tier", 50, "Old desc", "stake", 500, 5);
    const updateResult = contract.updateTier(
      accounts.deployer,
      "test-tier",
      75,
      "New desc",
      "burn",
      2000,
      20
    );
    expect(updateResult).toEqual({ ok: true, value: true });
    const tier = contract.getTier("test-tier").value as Tier;
    expect(tier.requiredTokens).toBe(75);
    expect(tier.description).toBe("New desc");
    expect(tier.accessType).toBe("burn");
  });

  it("should remove a tier as admin", () => {
    contract.defineTier(accounts.deployer, "removable", 100, "Test", "burn", 1000, 10);
    const removeResult = contract.removeTier(accounts.deployer, "removable");
    expect(removeResult).toEqual({ ok: true, value: true });
    const tier = contract.getTier("removable").value;
    expect(tier).toBeNull();
  });

  it("should unlock a tier with burn access", () => {
    contract.defineTier(accounts.deployer, "burn-tier", 200, "Burn test", "burn", 0, 0);
    const unlockResult = contract.unlockTier(accounts.user1, "burn-tier");
    expect(unlockResult).toEqual({ ok: true, value: 0 }); // Permanent
    const balanceAfter = contract.tokenContract.getBalance(accounts.user1).value as number;
    expect(balanceAfter).toBe(10000 - 200);
    const access = contract.getUserAccessList(accounts.user1).value as UserAccessEntry[];
    expect(access.some((a) => a.tierName === "burn-tier" && a.active)).toBe(true);
  });

  it("should unlock a tier with stake access", () => {
    contract.defineTier(accounts.deployer, "stake-tier", 300, "Stake test", "stake", 1500, 0);
    const unlockResult = contract.unlockTier(accounts.user1, "stake-tier");
    expect(unlockResult).toEqual({ ok: true, value: 100 + 1500 });
    const access = contract.getUserAccessList(accounts.user1).value as UserAccessEntry[];
    expect(access.some((a) => a.tierName === "stake-tier" && a.active)).toBe(true);
    const count = contract.getTierUserCount("stake-tier").value as number;
    expect(count).toBe(1);
    const contractBalance = contract.tokenContract.getBalance("contract").value as number;
    expect(contractBalance).toBe(300);
  });

  it("should prevent unlock with insufficient tokens", () => {
    contract.defineTier(accounts.deployer, "high-tier", 20000, "High cost", "burn", 1000, 0);
    const unlockResult = contract.unlockTier(accounts.user1, "high-tier");
    expect(unlockResult).toEqual({ ok: false, value: 102 });
  });

  it("should prevent unlock if already active", () => {
    contract.defineTier(accounts.deployer, "active-tier", 100, "Active test", "burn", 1000, 0);
    contract.unlockTier(accounts.user1, "active-tier");
    const secondUnlock = contract.unlockTier(accounts.user1, "active-tier");
    expect(secondUnlock).toEqual({ ok: false, value: 103 });
  });

  it("should renew an expired tier", () => {
    contract.defineTier(accounts.deployer, "renew-tier", 150, "Renew test", "burn", 50, 0);
    contract.unlockTier(accounts.user1, "renew-tier");
    contract.advanceBlocks(60); // Expire
    const renewResult = contract.renewTier(accounts.user1, "renew-tier");
    expect(renewResult).toEqual({ ok: true, value: 160 + 50 }); // current after advance 160, +50
    const access = contract.getUserAccessList(accounts.user1).value as UserAccessEntry[];
    const renewed = access.find((a) => a.tierName === "renew-tier");
    expect(renewed?.active).toBe(true);
    expect(renewed?.expiresAt).toBe(160 + 50);
  });

  it("should prevent renew if not expired", () => {
    contract.defineTier(accounts.deployer, "non-expired", 100, "Test", "burn", 1000, 0);
    contract.unlockTier(accounts.user1, "non-expired");
    const renewResult = contract.renewTier(accounts.user1, "non-expired");
    expect(renewResult).toEqual({ ok: false, value: 103 });
  });

  it("should revoke access and refund stake", () => {
    contract.defineTier(accounts.deployer, "revoke-stake", 250, "Revoke test", "stake", 1000, 0);
    contract.unlockTier(accounts.user1, "revoke-stake");
    const revokeResult = contract.revokeAccess(accounts.user1, "revoke-stake");
    expect(revokeResult).toEqual({ ok: true, value: true });
    const access = contract.getUserAccessList(accounts.user1).value as UserAccessEntry[];
    const revoked = access.find((a) => a.tierName === "revoke-stake");
    expect(revoked?.active).toBe(false);
    const count = contract.getTierUserCount("revoke-stake").value as number;
    expect(count).toBe(0);
    const userBalanceAfter = contract.tokenContract.getBalance(accounts.user1).value as number;
    expect(userBalanceAfter).toBe(10000); // Refunded
    const contractBalance = contract.tokenContract.getBalance("contract").value as number;
    expect(contractBalance).toBe(0);
  });

  it("should check active access correctly", () => {
    contract.defineTier(accounts.deployer, "check-tier", 100, "Check test", "burn", 0, 0);
    contract.unlockTier(accounts.user1, "check-tier");
    const checkResult = contract.checkTierAccess(accounts.user1, "check-tier");
    expect(checkResult).toEqual({ ok: true, value: true });
  });

  it("should check expired access as false", () => {
    contract.defineTier(accounts.deployer, "expire-check", 100, "Expire test", "burn", 10, 0);
    contract.unlockTier(accounts.user1, "expire-check");
    contract.advanceBlocks(15);
    const checkResult = contract.checkTierAccess(accounts.user1, "expire-check");
    expect(checkResult).toEqual({ ok: true, value: false });
  });

  it("should handle tier capacity limit", () => {
    contract.defineTier(accounts.deployer, "limited-tier", 100, "Limited", "burn", 1000, 1);
    contract.unlockTier(accounts.user1, "limited-tier");
    const secondUnlock = contract.unlockTier(accounts.user2, "limited-tier");
    expect(secondUnlock).toEqual({ ok: false, value: 101 }); // Invalid tier due to full
  });
});