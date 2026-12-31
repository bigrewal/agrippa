from pathlib import Path

from aws_cdk import App, Environment, IgnoreMode
from aws_cdk import aws_ecr_assets as assets
from aws_cdk import aws_ecs as ecs

from infrastructure.app_stacks.agrippa_stack import AgrippaStack
from infrastructure.config import Deployment, load_local_context

ROOT = Path(__file__).resolve().parent


def main():
    app = App()
    deployment = Deployment(app.node, load_local_context(ROOT / "cdk.local.json"))
    for artifact in ("codex", "codex-revision"):
        path = ROOT / "infrastructure" / ".build" / artifact
        if not path.is_file() or not path.stat().st_size:
            raise SystemExit("Prepare the Linux ARM64 release with infrastructure/bin/build-codex.sh first.")
    if app.node.try_get_context("verifyCertificate") == "true":
        deployment.verify_certificate()
    image = ecs.ContainerImage.from_asset(
        str(ROOT), file="infrastructure/Dockerfile", platform=assets.Platform.LINUX_ARM64,
        ignore_mode=IgnoreMode.DOCKER,
        exclude=["infrastructure/.build/worker-repository.tar.gz", "infrastructure/.build/worker-repository-revision"],
    )
    AgrippaStack(
        app, deployment.stack_id, env=Environment(account=deployment.account, region=deployment.region),
        image=image, **deployment.stack_options(),
    )
    app.synth()


if __name__ == "__main__":
    main()
