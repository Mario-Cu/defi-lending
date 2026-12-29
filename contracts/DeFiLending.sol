// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title Simplified DeFi lending protocol
/// @author Mario Cobreros del Caz
/// @notice Deposit collateral, borrow against it, repay, and liquidate positions that owe too much.
/// @dev Teaching project. Amounts are units in an internal ledger, not tokens: nothing is
///      transferred when somebody deposits, withdraws, borrows, repays or liquidates.
///      Collateral and debt are worth the same (1:1) and there is no interest.
contract DeFiLending {
    /// @notice Percentages are in basis points: 10000 is 100 %.
    uint256 public constant BASIS_POINTS = 10000;

    /// @notice Test collateral that every account receives the first time it takes part.
    uint256 public constant STARTING_COLLATERAL = 1000;

    /// @notice Deposits cannot take a position above this.
    /// @dev Units are free, so without a limit one account could fill `totalCollateral`
    ///      up to the last uint256 and make everybody else's deposit overflow.
    uint256 public constant MAX_COLLATERAL = type(uint128).max;

    enum PositionStatus {
        None, // The account has never taken part
        Active,
        Liquidated // Until the account deposits, borrows or liquidates again
    }

    struct Position {
        uint256 collateral;
        uint256 debt;
        PositionStatus status;
        uint256 lastUpdateBlock;
    }

    /// @notice Account that can change the risk parameters.
    address public owner;

    /// @notice Loan-to-value: the most that can be borrowed, as a share of the collateral.
    uint256 public ltvRatio = 7500;

    /// @notice Debt above this share of the collateral can be liquidated.
    uint256 public liquidationThreshold = 8500;

    /// @notice Extra collateral that the liquidator takes, as a share of the debt.
    uint256 public liquidationPenalty = 1000;

    /// @notice Sum of the collateral of every position.
    uint256 public totalCollateral;

    /// @notice Sum of the debt of every position.
    uint256 public totalDebt;

    mapping(address => Position) public positions;

    event CollateralDeposited(address indexed user, uint256 amount, uint256 newCollateral);
    event CollateralWithdrawn(address indexed user, uint256 amount, uint256 remainingCollateral);
    event LoanTaken(address indexed borrower, uint256 amount, uint256 newDebt);
    event LoanRepaid(address indexed borrower, uint256 amount, uint256 remainingDebt);
    event PositionLiquidated(
        address indexed liquidatedUser,
        address indexed liquidator,
        uint256 debtRepaid,
        uint256 collateralSeized
    );
    event RiskParametersUpdated(uint256 ltvRatio, uint256 liquidationThreshold, uint256 liquidationPenalty);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    modifier onlyOwner() {
        require(msg.sender == owner, "Only the owner can do this");
        _;
    }

    constructor() {
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
    }

    // --- Users -------------------------------------------------------------------------

    /// @notice Add collateral to your position.
    function deposit(uint256 amount) external {
        require(amount > 0, "Amount must be greater than zero");
        require(amount <= MAX_COLLATERAL, "Deposit is too large");
        Position storage position = _open(msg.sender);
        require(position.collateral + amount <= MAX_COLLATERAL, "Deposit is too large");

        position.collateral += amount;
        totalCollateral += amount;

        emit CollateralDeposited(msg.sender, amount, position.collateral);
    }

    /// @notice Take collateral out, as long as what stays still covers your debt.
    function withdraw(uint256 amount) external {
        require(amount > 0, "Amount must be greater than zero");
        Position storage position = positions[msg.sender];
        require(position.collateral >= amount, "Not enough collateral");

        uint256 collateralAfter = position.collateral - amount;
        require(position.debt <= _maxDebt(collateralAfter), "Remaining collateral would not cover the debt");

        position.collateral = collateralAfter;
        position.lastUpdateBlock = block.number;
        totalCollateral -= amount;

        emit CollateralWithdrawn(msg.sender, amount, collateralAfter);
    }

    /// @notice Borrow against your collateral, up to the loan-to-value ratio.
    function borrow(uint256 amount) external {
        require(amount > 0, "Amount must be greater than zero");
        Position storage position = _open(msg.sender);
        require(amount <= _available(position), "Loan exceeds the loan-to-value limit");

        position.debt += amount;
        totalDebt += amount;

        emit LoanTaken(msg.sender, amount, position.debt);
    }

    /// @notice Pay back part or all of your debt. Anything above the debt is ignored.
    function repay(uint256 amount) external {
        require(amount > 0, "Amount must be greater than zero");
        Position storage position = positions[msg.sender];
        require(position.debt > 0, "There is no debt to repay");

        if (amount > position.debt) {
            amount = position.debt;
        }

        position.debt -= amount;
        position.lastUpdateBlock = block.number;
        totalDebt -= amount;

        emit LoanRepaid(msg.sender, amount, position.debt);
    }

    /// @notice Close the debt of a position over the liquidation threshold and take the same
    ///         amount of its collateral, plus the penalty.
    /// @dev The debt is taken as paid by the liquidator outside this ledger, like in `repay`.
    ///      What is left of the collateral still belongs to `user`, who can withdraw it.
    function liquidate(address user) external {
        require(user != msg.sender, "You cannot liquidate yourself");
        Position storage position = positions[user];
        (bool liquidatable, ) = isLiquidatable(user);
        require(liquidatable, "Position is not liquidatable");

        uint256 debtRepaid = position.debt;
        uint256 seized = debtRepaid + (debtRepaid * liquidationPenalty) / BASIS_POINTS;
        if (seized > position.collateral) {
            seized = position.collateral;
        }

        position.collateral -= seized;
        position.debt = 0;
        position.status = PositionStatus.Liquidated;
        position.lastUpdateBlock = block.number;
        totalDebt -= debtRepaid;

        // The collateral changes hands inside the protocol, so `totalCollateral` stays the same.
        _open(msg.sender).collateral += seized;

        emit PositionLiquidated(user, msg.sender, debtRepaid, seized);
    }

    // --- Owner -------------------------------------------------------------------------

    function transferOwnership(address newOwner) external onlyOwner {
        require(newOwner != address(0), "New owner cannot be the zero address");
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    /// @notice Change the limits for every position, open ones included.
    /// @dev With a fixed price and no interest, this is the only way a position can
    ///      become liquidatable.
    function setRiskParameters(uint256 newLtv, uint256 newThreshold, uint256 newPenalty) external onlyOwner {
        require(newLtv > 0, "Loan-to-value must be greater than zero");
        require(newThreshold > newLtv, "Threshold must be above the loan-to-value");
        require(newThreshold <= BASIS_POINTS, "Threshold cannot exceed 100%");
        require(newPenalty <= 5000, "Penalty cannot exceed 50%");

        ltvRatio = newLtv;
        liquidationThreshold = newThreshold;
        liquidationPenalty = newPenalty;

        emit RiskParametersUpdated(newLtv, newThreshold, newPenalty);
    }

    // --- Reading -----------------------------------------------------------------------

    /// @notice A position, and how much more it can borrow.
    function positionOf(address user)
        external
        view
        returns (uint256 collateral, uint256 debt, PositionStatus status, uint256 maxBorrowable)
    {
        Position storage position = positions[user];
        return (position.collateral, position.debt, position.status, _available(position));
    }

    /// @notice Whether a position can be liquidated.
    /// @return liquidatable True when the debt is above the liquidation threshold.
    /// @return limitUsed Debt as a share of the most it can reach, in basis points.
    ///         Rounded down, so exactly 10000 can be on either side of the limit.
    function isLiquidatable(address user) public view returns (bool liquidatable, uint256 limitUsed) {
        Position storage position = positions[user];
        if (position.debt == 0) {
            return (false, 0);
        }
        // Compared without dividing first: small positions would round down to a limit of zero.
        uint256 limit = position.collateral * liquidationThreshold;
        uint256 debt = position.debt * BASIS_POINTS;
        return (debt > limit, (debt * BASIS_POINTS) / limit);
    }

    /// @return collateral Total collateral.
    /// @return debt Total debt.
    /// @return utilization Debt as a share of the collateral, in basis points.
    function protocolStats() external view returns (uint256 collateral, uint256 debt, uint256 utilization) {
        collateral = totalCollateral;
        debt = totalDebt;
        utilization = collateral == 0 ? 0 : (debt * BASIS_POINTS) / collateral;
    }

    function riskParameters() external view returns (uint256 ltv, uint256 threshold, uint256 penalty) {
        return (ltvRatio, liquidationThreshold, liquidationPenalty);
    }

    /// @notice The least collateral that allows a loan of `amount`, rounded up.
    function collateralNeeded(uint256 amount) external view returns (uint256) {
        return (amount * BASIS_POINTS + ltvRatio - 1) / ltvRatio;
    }

    // --- Internal ----------------------------------------------------------------------

    /// @dev Marks the position as active and, the first time, gives it the starting collateral.
    function _open(address user) internal returns (Position storage position) {
        position = positions[user];
        if (position.status == PositionStatus.None) {
            position.collateral = STARTING_COLLATERAL;
            totalCollateral += STARTING_COLLATERAL;
            emit CollateralDeposited(user, STARTING_COLLATERAL, STARTING_COLLATERAL);
        }
        position.status = PositionStatus.Active;
        position.lastUpdateBlock = block.number;
    }

    function _maxDebt(uint256 collateral) internal view returns (uint256) {
        return (collateral * ltvRatio) / BASIS_POINTS;
    }

    function _available(Position storage position) internal view returns (uint256) {
        uint256 maxDebt = _maxDebt(position.collateral);
        return maxDebt > position.debt ? maxDebt - position.debt : 0;
    }
}
