"""Optional Optuna search space and BoTorch log noisy hypervolume acquisition."""


def load_proposer():
    import torch
    from botorch.acquisition.multi_objective.logei import qLogNoisyExpectedHypervolumeImprovement
    from botorch.fit import fit_gpytorch_mll
    from botorch.models import SingleTaskGP
    from botorch.optim import optimize_acqf
    from gpytorch.mlls import ExactMarginalLogLikelihood
    from optuna.distributions import FloatDistribution

    def propose(trials, specs, seed):
        space = {key: FloatDistribution(lo, hi) for key, (_, lo, hi) in specs.items()}
        observations = [t for t in trials if t["feasible"]] or trials
        if len(observations) < 2:
            return None
        x = torch.tensor([[(t["profile"][k] - d.low) / (d.high - d.low) for k, d in space.items()]
                          for t in observations], dtype=torch.double)
        y = torch.tensor([t["objectives"] for t in observations], dtype=torch.double)
        bounds = torch.stack([torch.zeros_like(x[0]), torch.ones_like(x[0])])
        with torch.random.fork_rng(devices=[]):
            torch.random.default_generator.manual_seed(seed)
            model = SingleTaskGP(x, y)
            fit_gpytorch_mll(ExactMarginalLogLikelihood(model.likelihood, model))
            acquisition = qLogNoisyExpectedHypervolumeImprovement(
                model=model, ref_point=[0.0, 0.0, -2.0], X_baseline=x)
            candidate, _ = optimize_acqf(acquisition, bounds, q=1, num_restarts=4, raw_samples=64)
        return {k: d.low + v * (d.high - d.low) for (k, d), v in zip(space.items(), candidate[0].tolist())}

    return propose
