// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title Protocolo de Prestamos DeFi Simplificado
/// @author Mario Cobreros del Caz - Master Ingenieria Informatica UVa
/// @notice Implementa un sistema de lending descentralizado con colateralizacion.
contract DeFiLending {

    uint256 public constant BASIS_POINTS = 10000;
    uint256 public constant COLATERAL_INICIAL = 1000;

    address public owner;
    uint256 public ltvRatio;
    uint256 public liquidationThreshold;
    uint256 public liquidationPenalty;
    uint256 public totalCollateral;
    uint256 public totalDebt;

    enum PositionStatus { Inexistente, Activa, Liquidada }

    struct UserPosition {
        uint256 collateralDeposited;
        uint256 debtAmount;
        PositionStatus status;
        uint256 lastUpdateBlock;
    }

    mapping(address => UserPosition) public positions;
    mapping(address => bool) private colateralInicialAsignado;

    event CollateralDeposited(address indexed user, uint256 amount, uint256 newTotalCollateral);
    event CollateralWithdrawn(address indexed user, uint256 amount, uint256 remainingCollateral);
    event LoanTaken(address indexed borrower, uint256 amount, uint256 totalDebtAfter);
    event LoanRepaid(address indexed borrower, uint256 amount, uint256 remainingDebt);
    event PositionLiquidated(address indexed liquidatedUser, address indexed liquidator, uint256 debtRepaid, uint256 collateralSeized);
    event RiskParametersUpdated(uint256 newLTV, uint256 newLiquidationThreshold, uint256 newLiquidationPenalty);

    constructor() {
        owner = msg.sender;
        ltvRatio = 7500;
        liquidationThreshold = 8500;
        liquidationPenalty = 1000;
    }

    modifier onlyOwner() {
        require(msg.sender == owner, "Solo el owner puede ejecutar");
        _;
    }

    function transferirPropiedad(address _nuevoOwner) public onlyOwner {
        require(_nuevoOwner != address(0), "Owner no valido");
        owner = _nuevoOwner;
    }

    function actualizarParametrosRiesgo(
        uint256 _ltvRatio,
        uint256 _liquidationThreshold,
        uint256 _liquidationPenalty
    ) public onlyOwner {
        require(_ltvRatio <= BASIS_POINTS, "LTV no puede superar 100%");
        require(_liquidationThreshold <= BASIS_POINTS, "Threshold no puede superar 100%");
        require(_liquidationThreshold > _ltvRatio, "Threshold debe ser mayor que LTV");
        require(_liquidationPenalty <= 5000, "Penalizacion maxima 50%");

        ltvRatio = _ltvRatio;
        liquidationThreshold = _liquidationThreshold;
        liquidationPenalty = _liquidationPenalty;

        emit RiskParametersUpdated(_ltvRatio, _liquidationThreshold, _liquidationPenalty);
    }

    function deposit(uint256 _amount) public {
        require(_amount > 0, "Monto debe ser mayor a cero");
        _asignarColateralInicialSiHaceFalta(msg.sender);

        if (positions[msg.sender].status == PositionStatus.Inexistente) {
            positions[msg.sender].status = PositionStatus.Activa;
        }

        positions[msg.sender].collateralDeposited += _amount;
        positions[msg.sender].lastUpdateBlock = block.number;
        totalCollateral += _amount;

        emit CollateralDeposited(msg.sender, _amount, positions[msg.sender].collateralDeposited);
    }

    function withdraw(uint256 _amount) public {
        require(_amount > 0, "Monto debe ser mayor a cero");
        
        UserPosition storage position = positions[msg.sender];
        
        require(position.status == PositionStatus.Activa, "No tienes posicion activa");
        require(position.collateralDeposited >= _amount, "Colateral insuficiente");

        uint256 collateralAfter = position.collateralDeposited - _amount;

        if (position.debtAmount > 0) {
            uint256 maxDebtAllowed = (collateralAfter * ltvRatio) / BASIS_POINTS;
            require(position.debtAmount <= maxDebtAllowed, "Retiro dejaria posicion sub-colateralizada");
        }

        position.collateralDeposited = collateralAfter;
        position.lastUpdateBlock = block.number;
        totalCollateral -= _amount;

        emit CollateralWithdrawn(msg.sender, _amount, collateralAfter);
    }

    function borrow(uint256 _amount) public {
        require(_amount > 0, "Monto debe ser mayor a cero");
        _asignarColateralInicialSiHaceFalta(msg.sender);

        UserPosition storage position = positions[msg.sender];

        require(position.status == PositionStatus.Activa, "Debes depositar colateral primero");
        require(position.collateralDeposited > 0, "No tienes colateral depositado");

        uint256 newTotalDebt = position.debtAmount + _amount;
        uint256 maxDebtAllowed = (position.collateralDeposited * ltvRatio) / BASIS_POINTS;
        require(newTotalDebt <= maxDebtAllowed, "Prestamo excede el LTV permitido");

        position.debtAmount = newTotalDebt;
        position.lastUpdateBlock = block.number;
        totalDebt += _amount;

        emit LoanTaken(msg.sender, _amount, newTotalDebt);
    }

    function repay(uint256 _amount) public {
        require(_amount > 0, "Monto debe ser mayor a cero");

        UserPosition storage position = positions[msg.sender];

        require(position.status == PositionStatus.Activa, "No tienes posicion activa");
        require(position.debtAmount > 0, "No tienes deuda que repagar");

        uint256 amountToRepay = _amount;
        if (amountToRepay > position.debtAmount) {
            amountToRepay = position.debtAmount;
        }

        position.debtAmount -= amountToRepay;
        position.lastUpdateBlock = block.number;
        totalDebt -= amountToRepay;

        emit LoanRepaid(msg.sender, amountToRepay, position.debtAmount);
    }

    function liquidate(address _user) public {
        require(_user != address(0), "Direccion invalida");
        require(_user != msg.sender, "No puedes liquidarte a ti mismo");

        UserPosition storage position = positions[_user];

        require(position.status == PositionStatus.Activa, "Posicion no activa");
        require(position.debtAmount > 0, "Posicion no tiene deuda");

        uint256 healthFactor = (position.collateralDeposited * liquidationThreshold) / BASIS_POINTS;
        require(position.debtAmount > healthFactor, "Posicion no es liquidable");

        uint256 collateralToSeize = position.debtAmount + (position.debtAmount * liquidationPenalty) / BASIS_POINTS;

        if (collateralToSeize > position.collateralDeposited) {
            collateralToSeize = position.collateralDeposited;
        }

        uint256 debtRepaid = position.debtAmount;

        position.collateralDeposited -= collateralToSeize;
        position.debtAmount = 0;
        position.status = PositionStatus.Liquidada;
        position.lastUpdateBlock = block.number;

        totalCollateral -= collateralToSeize;
        totalDebt -= debtRepaid;

        _asignarColateralInicialSiHaceFalta(msg.sender);
        if (positions[msg.sender].status == PositionStatus.Inexistente) {
            positions[msg.sender].status = PositionStatus.Activa;
        }
        positions[msg.sender].collateralDeposited += collateralToSeize;

        emit PositionLiquidated(_user, msg.sender, debtRepaid, collateralToSeize);
    }

    function obtenerMiPosicion() public view returns (
        uint256 collateral,
        uint256 debt,
        PositionStatus status,
        uint256 maxBorrowable
    ) {
        UserPosition storage position = positions[msg.sender];
        collateral = position.collateralDeposited;
        debt = position.debtAmount;
        status = position.status;
        
        uint256 maxDebt = (collateral * ltvRatio) / BASIS_POINTS;
        maxBorrowable = maxDebt > debt ? maxDebt - debt : 0;
    }

    function obtenerPosicionUsuario(address _user) public view returns (UserPosition memory) {
        return positions[_user];
    }

    function esLiquidable(address _user) public view returns (bool liquidable, uint256 healthRatio) {
        UserPosition storage position = positions[_user];
        
        if (position.debtAmount == 0 || position.collateralDeposited == 0) {
            return (false, 0);
        }

        uint256 maxDebtBeforeLiquidation = (position.collateralDeposited * liquidationThreshold) / BASIS_POINTS;
        
        healthRatio = (position.debtAmount * BASIS_POINTS) / maxDebtBeforeLiquidation;
        liquidable = position.debtAmount > maxDebtBeforeLiquidation;
    }

    function obtenerEstadisticasProtocolo() public view returns (
        uint256 _totalCollateral,
        uint256 _totalDebt,
        uint256 utilizationRate
    ) {
        _totalCollateral = totalCollateral;
        _totalDebt = totalDebt;
        
        if (totalCollateral > 0) {
            utilizationRate = (totalDebt * BASIS_POINTS) / totalCollateral;
        } else {
            utilizationRate = 0;
        }
    }

    function obtenerParametrosRiesgo() public view returns (
        uint256 _ltvRatio,
        uint256 _liquidationThreshold,
        uint256 _liquidationPenalty
    ) {
        return (ltvRatio, liquidationThreshold, liquidationPenalty);
    }

    function calcularColateralNecesario(uint256 _borrowAmount) public view returns (uint256) {
        return (_borrowAmount * BASIS_POINTS) / ltvRatio;
    }

    function _asignarColateralInicialSiHaceFalta(address _usuario) internal {
        if (!colateralInicialAsignado[_usuario]) {
            positions[_usuario].collateralDeposited = COLATERAL_INICIAL;
            positions[_usuario].status = PositionStatus.Activa;
            totalCollateral += COLATERAL_INICIAL;
            colateralInicialAsignado[_usuario] = true;
        }
    }
}

